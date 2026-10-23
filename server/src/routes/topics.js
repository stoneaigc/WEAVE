import { Router } from 'express'
import db from '../db.js'
import { parsePaging, paginate } from '../paging.js'
import { chatComplete } from '../aiConfig.js'
import { moveToTrash } from '../trash.js'

const router = Router()

/** 选题生命周期：待定 → 已选 → 成稿中 → 已完成，旁支是已放弃 */
export const STATUS = {
  pending: { label: '待定', color: 'muted' },
  selected: { label: '已选', color: 'brand' },
  drafting: { label: '成稿中', color: 'warn' },
  done: { label: '已完成', color: 'ok' },
  discarded: { label: '已放弃', color: 'muted' }
}

const FLOW = { pending: ['selected', 'discarded'], selected: ['drafting', 'discarded'], drafting: ['done', 'selected'], done: [], discarded: ['pending'] }

function normalizeStatus(s, fallback = 'pending') {
  return Object.prototype.hasOwnProperty.call(STATUS, s) ? s : fallback
}

/** 选题列表：分页 + 状态筛选 + 关键词 */
router.get('/', (req, res) => {
  const { status, origin, q } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 20 })

  const where = []
  const params = []
  if (status && STATUS[status]) {
    where.push('status = ?')
    params.push(status)
  }
  if (origin === 'hot') where.push('from_hot = 1')
  if (origin === 'monitor') where.push('from_monitor = 1')
  if (origin === 'material') where.push('from_material = 1')
  if (origin === 'manual') where.push('from_hot = 0 AND from_monitor = 0 AND from_material = 0')
  if (q) {
    where.push('(title LIKE ? OR summary LIKE ? OR note LIKE ?)')
    params.push(`%${q}%`, `%${q}%`, `%${q}%`)
  }

  const { items, pagination } = paginate(db, {
    select:
      'id, hotspot_id, title, platform, summary, url, status, from_hot, from_monitor, from_material, note, created_at, updated_at',
    from: 'topics',
    where,
    params,
    order: 'updated_at DESC, id DESC',
    page,
    perPage,
    offset
  })

  // 状态计数始终统计全量，这样切换筛选时左侧数量不会跟着变
  const rows = db.prepare('SELECT status, COUNT(*) AS c FROM topics GROUP BY status').all()
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, 0]))
  rows.forEach((r) => {
    if (counts[r.status] != null) counts[r.status] = r.c
  })
  counts.all = Object.values(counts).reduce((a, b) => a + b, 0)

  res.json({ ok: true, data: { items, pagination, counts } })
})

/** 手工新建选题 */
router.post('/', (req, res) => {
  const title = String(req.body?.title || '').trim()
  if (!title) return res.status(400).json({ ok: false, error: '选题标题不能为空' })

  const info = db
    .prepare(
      `INSERT INTO topics (title, platform, summary, url, status, note)
       VALUES (?, ?, ?, ?, 'pending', ?)`
    )
    .run(
      title,
      String(req.body?.platform || '').trim() || null,
      String(req.body?.summary || '').trim() || null,
      String(req.body?.url || '').trim() || null,
      String(req.body?.note || '').trim() || null
    )
  res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已加入选题池' })
})

/** 从热点转入：已转过的热点直接跳过，避免重复选题 */
router.post('/from-hotspot', (req, res) => {
  const id = Number(req.body?.hotspot_id)
  if (!id) return res.status(400).json({ ok: false, error: '缺少 hotspot_id' })

  const hot = db.prepare('SELECT id, platform, title, url, summary, heat_raw FROM hotspots WHERE id = ?').get(id)
  if (!hot) return res.status(404).json({ ok: false, error: '热点不存在' })

  const exists = db.prepare('SELECT id FROM topics WHERE hotspot_id = ?').get(id)
  if (exists) return res.json({ ok: true, data: { id: exists.id, duplicated: true }, message: '该热点已在选题池中' })

  const info = db
    .prepare(
      `INSERT INTO topics (hotspot_id, title, platform, summary, url, status, from_hot)
       VALUES (?, ?, ?, ?, ?, 'pending', 1)`
    )
    .run(id, hot.title, hot.platform, hot.summary || null, hot.url || null)

  res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已转入选题池' })
})

/** 批量转入：逐条判定，返回成功/重复数，不让整批因为一条重复而失败 */
router.post('/batch-from-hotspots', (req, res) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean)
  if (!ids.length) return res.status(400).json({ ok: false, error: '未选择热点' })

  let added = 0
  let duplicated = 0
  const insert = db.prepare(
    `INSERT INTO topics (hotspot_id, title, platform, summary, url, status, from_hot)
     VALUES (?, ?, ?, ?, ?, 'pending', 1)`
  )
  const tx = db.transaction((list) => {
    for (const id of list) {
      const hot = db.prepare('SELECT id, platform, title, url, summary FROM hotspots WHERE id = ?').get(id)
      if (!hot) continue
      if (db.prepare('SELECT id FROM topics WHERE hotspot_id = ?').get(id)) {
        duplicated++
        continue
      }
      insert.run(id, hot.title, hot.platform, hot.summary || null, hot.url || null)
      added++
    }
  })
  tx(ids)

  res.json({ ok: true, data: { added, duplicated }, message: `转入 ${added} 条${duplicated ? `，跳过重复 ${duplicated} 条` : ''}` })
})

/** 状态流转：只放行有限状态机里允许的边，防止脏状态 */
router.patch('/:id/status', (req, res) => {
  const id = Number(req.params.id)
  const target = normalizeStatus(String(req.body?.status || ''))
  const row = db.prepare('SELECT id, status FROM topics WHERE id = ?').get(id)
  if (!row) return res.status(404).json({ ok: false, error: '选题不存在' })
  if (row.status === target) return res.json({ ok: true, data: { id, status: target } })

  const allowed = FLOW[row.status] || []
  if (!allowed.includes(target)) {
    return res.status(400).json({
      ok: false,
      error: `不能从「${STATUS[row.status]?.label || row.status}」直接变为「${STATUS[target].label}」`
    })
  }

  db.prepare("UPDATE topics SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(target, id)
  res.json({ ok: true, data: { id, status: target }, message: `已标为「${STATUS[target].label}」` })
})

router.put('/:id', (req, res) => {
  const id = Number(req.params.id)
  const row = db.prepare('SELECT id FROM topics WHERE id = ?').get(id)
  if (!row) return res.status(404).json({ ok: false, error: '选题不存在' })
  const title = String(req.body?.title || '').trim()
  if (!title) return res.status(400).json({ ok: false, error: '标题不能为空' })

  db.prepare(
    `UPDATE topics SET title = ?, note = ?, updated_at = datetime('now','localtime')
     WHERE id = ?`
  ).run(title, String(req.body?.note || '').trim() || null, id)
  res.json({ ok: true, data: { id }, message: '已保存' })
})

router.delete('/:id', (req, res) => {
  const trashId = moveToTrash('topic', Number(req.params.id))
  if (!trashId) return res.status(404).json({ ok: false, error: '选题不存在' })
  res.json({ ok: true, data: { trash_id: trashId }, message: '已删除，可在回收站还原' })
})

/**
 * AI 选题建议：拿当前榜单前 N 条热点当素材，让模型挑出适合本号的角度。
 * 保守做法——只喂标题和平台，不喂正文，省 token 也避免版权问题。
 */
router.post('/ai-suggest', async (req, res) => {
  const n = Math.min(Number(req.body?.count) || 30, 50)
  const hots = db
    .prepare('SELECT platform, title FROM hotspots ORDER BY heat_norm DESC LIMIT ?')
    .all(n)

  if (!hots.length) {
    return res.status(400).json({ ok: false, error: '热点库为空，先去热点看板采集一轮' })
  }

  const listing = hots.map((h, i) => `${i + 1}. [${h.platform}] ${h.title}`).join('\n')

  const prompt =
    `你是公众号「三石AIGC」的选题编辑。账号定位：AI 科技深度号，写给想用 AI 提效的普通职场人。\n\n` +
    `以下是当前全网热点榜单：\n${listing}\n\n` +
    `请从中挑出 5 个最适合本账号写的选题角度。要求：\n` +
    `1. 必须是能给职场人带来实际价值的，不要纯资讯搬运\n` +
    `2. 每个选题给出一个新的切入角度，而不是复述热点标题\n` +
    `3. 避开政治敏感与未经证实的传闻\n\n` +
    `严格只输出 JSON，不要任何额外文字、不要 markdown 代码块：\n` +
    `{"topics":[{"title":"选题标题（15字内）","angle":"切入角度一句话（40字内）","source_index":1}]}`

  try {
    const r = await chatComplete({
      kind: 'draft',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.8,
      maxTokens: 1500
    })

    const raw = String(r.content || '').trim()
    // 模型偶尔会包一层 ```json，剥掉再解析
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    let parsed
    try {
      parsed = JSON.parse(cleaned)
    } catch {
      return res.status(502).json({ ok: false, error: '模型返回的不是合法 JSON，请重试', raw: raw.slice(0, 300) })
    }

    const list = (parsed.topics || []).slice(0, 5).map((t) => ({
      title: String(t.title || '').trim(),
      angle: String(t.angle || '').trim(),
      source: t.source_index ? hots[Number(t.source_index) - 1]?.title || '' : ''
    }))

    res.json({ ok: true, data: { items: list, model: r.model, costMs: r.costMs } })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/** 把 AI 建议批量收进选题池 */
router.post('/ai-suggest/adopt', (req, res) => {
  const items = req.body?.items || []
  if (!items.length) return res.status(400).json({ ok: false, error: '未选择建议' })

  const insert = db.prepare(
    `INSERT INTO topics (title, platform, summary, status, from_hot) VALUES (?, ?, ?, 'pending', 1)`
  )
  const tx = db.transaction((list) => {
    let n = 0
    for (const it of list) {
      const title = String(it.title || '').trim()
      if (!title) continue
      insert.run(title, null, String(it.angle || '').trim() || null)
      n++
    }
    return n
  })
  const added = tx(items)
  res.json({ ok: true, data: { added }, message: `已收录 ${added} 个选题` })
})

export default router
