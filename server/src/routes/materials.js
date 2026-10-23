import { Router } from 'express'
import db from '../db.js'
import { parsePaging, paginate } from '../paging.js'
import { searchWechat, materialHash, scriptAvailable } from '../sources/wechat.js'
import { moveToTrash } from '../trash.js'

const router = Router()

/**
 * 按需补搜（FR-08 · B 类源）
 *
 * 与自动采集轮严格隔离：结果只进 materials，不进 hotspots。
 * 反爬限流的处理原则：不重试、不换词兜底，直接把人话原因抛给前端。
 */
router.post('/search', async (req, res) => {
  const keyword = String(req.body?.keyword || '').trim()
  if (!keyword) return res.status(400).json({ ok: false, error: '请输入检索关键词' })
  if (keyword.length > 60)
    return res.status(400).json({ ok: false, error: '关键词太长（≤60 字），换更短的词命中率更高' })

  const num = Math.min(50, Math.max(1, Number(req.body?.num) || 10))
  const days = Math.max(0, Number(req.body?.days) || 0)

  let result
  try {
    result = await searchWechat(keyword, { num, days })
  } catch (e) {
    return res.status(e.code === 'NO_SCRIPT' ? 500 : 502).json({ ok: false, error: e.message })
  }

  if (!result.articles.length) {
    return res.json({
      ok: true,
      data: { keyword, added: 0, duplicated: 0, items: [] },
      message: '没搜到结果。可能是触发了反爬限流，或这个词太窄——换更少特殊字符的关键词再试。'
    })
  }

  const insert = db.prepare(
    `INSERT INTO materials (keyword, title, url, summary, source_account, published_at, content_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const findByHash = db.prepare('SELECT id FROM materials WHERE content_hash = ?')

  let added = 0
  let duplicated = 0
  const ids = []
  const insertMany = db.transaction((rows) => {
    for (const a of rows) {
      const hash = materialHash(a.title, a.source_account)
      const exist = findByHash.get(hash)
      if (exist) {
        duplicated += 1
        ids.push(exist.id)
        continue
      }
      const info = insert.run(
        keyword,
        a.title,
        a.url || null,
        a.summary || null,
        a.source_account || null,
        a.published_at || null,
        hash
      )
      added += 1
      ids.push(info.lastInsertRowid)
    }
  })
  insertMany(result.articles)

  const items = db
    .prepare(
      `SELECT id, keyword, title, url, summary, source_account, published_at, used, topic_id, created_at
       FROM materials WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`
    )
    .all(...ids)

  res.json({
    ok: true,
    data: { keyword, added, duplicated, items },
    message: `搜到 ${result.articles.length} 篇：新增 ${added} 篇${duplicated ? `，${duplicated} 篇此前已在素材区` : ''}`
  })
})

/** 素材区列表：分页 + 关键词/来源筛选 */
router.get('/', (req, res) => {
  const { q, keyword, onlyUnused } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 10 })

  const where = []
  const params = []
  if (keyword) {
    where.push('keyword LIKE ?')
    params.push(`%${keyword}%`)
  }
  if (q) {
    where.push('(title LIKE ? OR summary LIKE ? OR source_account LIKE ?)')
    params.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }
  if (String(onlyUnused || '') === '1') where.push('used = 0')

  const { items, pagination } = paginate(db, {
    select:
      'id, keyword, title, url, summary, source_account, published_at, used, topic_id, created_at',
    from: 'materials',
    where,
    params,
    order: 'id DESC',
    page,
    perPage,
    offset
  })

  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN used = 1 THEN 1 ELSE 0 END) AS used_count,
              COUNT(DISTINCT keyword) AS keyword_count
       FROM materials`
    )
    .get()

  res.json({
    ok: true,
    data: {
      items,
      pagination,
      stats: { total: stats.total || 0, used: stats.used_count || 0, keywords: stats.keyword_count || 0 }
    }
  })
})

/** 检索能力是否可用（脚本在不在），前端据此灰显按钮 */
router.get('/status', (req, res) => {
  res.json({ ok: true, data: { available: scriptAvailable() } })
})

/** 素材转选题：同一篇只转一次，重复点击返回已有选题 */
router.post('/:id/to-topic', (req, res) => {
  const id = Number(req.params.id)
  const m = db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
  if (!m) return res.status(404).json({ ok: false, error: '素材不存在' })

  if (m.topic_id) {
    const t = db.prepare('SELECT id, title, status FROM topics WHERE id = ?').get(m.topic_id)
    if (t) {
      return res.json({
        ok: true,
        data: { id: t.id, duplicated: true },
        message: `该素材已转过选题「${t.title}」`
      })
    }
  }

  const note = `素材：${m.source_account || '公众号'}｜检索词「${m.keyword}」`
  const info = db
    .prepare(
      `INSERT INTO topics (title, platform, summary, url, status, note, from_material)
       VALUES (?, '公众号', ?, ?, 'pending', ?, 1)`
    )
    .run(m.title, m.summary || null, m.url || null, note)
  db.prepare('UPDATE materials SET topic_id = ?, used = 1 WHERE id = ?').run(info.lastInsertRowid, id)

  res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已转入选题池（来源标记为「素材」）' })
})

/** 批量转选题 */
router.post('/batch-to-topics', (req, res) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean)
  if (!ids.length) return res.status(400).json({ ok: false, error: '未选择素材' })

  let created = 0
  let skipped = 0
  const run = db.transaction(() => {
    for (const id of ids) {
      const m = db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
      if (!m || m.topic_id) {
        skipped += 1
        continue
      }
      const note = `素材：${m.source_account || '公众号'}｜检索词「${m.keyword}」`
      const info = db
        .prepare(
          `INSERT INTO topics (title, platform, summary, url, status, note, from_material)
           VALUES (?, '公众号', ?, ?, 'pending', ?, 1)`
        )
        .run(m.title, m.summary || null, m.url || null, note)
      db.prepare('UPDATE materials SET topic_id = ?, used = 1 WHERE id = ?').run(info.lastInsertRowid, id)
      created += 1
    }
  })
  run()

  res.json({
    ok: true,
    data: { created, skipped },
    message: `已转 ${created} 篇进选题池${skipped ? `，${skipped} 篇此前已转过` : ''}`
  })
})

router.delete('/:id', (req, res) => {
  const trashId = moveToTrash('material', Number(req.params.id))
  if (!trashId) return res.status(404).json({ ok: false, error: '素材不存在' })
  res.json({ ok: true, data: { trash_id: trashId }, message: '已删除，可在回收站还原' })
})

export default router
