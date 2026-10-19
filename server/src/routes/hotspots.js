import { Router } from 'express'
import db from '../db.js'
import { runAll, runSource, getLastRun, listSources } from '../collector.js'
import { parsePaging, paginate, paginateArray } from '../paging.js'

const router = Router()

/** 源状态列表 */
router.get('/sources', (req, res) => {
  res.json({ ok: true, data: { sources: listSources(), lastRun: getLastRun() } })
})

/** 启停单个源 */
router.post('/sources/:key/toggle', (req, res) => {
  const row = db.prepare('SELECT id, enabled FROM sources WHERE key = ?').get(req.params.key)
  if (!row) return res.status(404).json({ ok: false, error: '源不存在' })
  db.prepare('UPDATE sources SET enabled = ? WHERE id = ?').run(row.enabled ? 0 : 1, row.id)
  res.json({ ok: true, data: { key: req.params.key, enabled: !row.enabled } })
})

/** 手动触发采集：不传 key 则跑全部 */
router.post('/collect', async (req, res) => {
  const key = req.body?.key
  try {
    const data = key ? { results: [await runSource(key)] } : await runAll()
    res.json({ ok: true, data, message: '采集完成' })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/** 上一次采集结果 */
router.get('/collect/status', (req, res) => {
  res.json({ ok: true, data: getLastRun() })
})

/** 热点流：默认按归一化热度降序（跨源可比）；指定单一平台后可按 heat_raw 排 */
router.get('/list', (req, res) => {
  const { platform, source, q, sort = 'norm' } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 20 })

  const where = []
  const params = []
  if (platform) {
    where.push('platform = ?')
    params.push(platform)
  }
  if (source) {
    where.push('source_key = ?')
    params.push(source)
  }
  if (q) {
    where.push('(title LIKE ? OR summary LIKE ?)')
    params.push(`%${q}%`, `%${q}%`)
  }

  const order = sort === 'raw' ? 'heat_raw DESC, id ASC' : 'heat_norm DESC, id ASC'
  const { items, pagination } = paginate(db, {
    select:
      'id, platform, source_key, title, url, summary, heat_raw, heat_norm, peak_heat, first_seen_at, fetched_at',
    from: 'hotspots',
    where,
    params,
    order,
    page,
    perPage,
    offset
  })

  // 统计与平台分布始终反映全量，不跟随当前筛选条件，否则切筛选时数字会跳变
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COUNT(DISTINCT platform) AS platforms,
              COUNT(DISTINCT source_key) AS sources,
              MAX(fetched_at) AS last_fetched_at
       FROM hotspots`
    )
    .get()

  const byPlatform = db
    .prepare('SELECT platform, COUNT(*) AS cnt FROM hotspots GROUP BY platform ORDER BY cnt DESC')
    .all()

  res.json({ ok: true, data: { items, pagination, stats, byPlatform } })
})

/**
 * 飙升榜：拿每个热点最近两条热度日志比增速。
 * 只看有历史的热点（新进榜的没有对比基准，不能算"飙升"）。
 */
router.get('/rising', (req, res) => {
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 10 })
  const rows = db
    .prepare(
      `SELECT h.id, h.platform, h.title, h.url, h.heat_raw, h.heat_norm,
              (SELECT heat FROM hotspot_heat_log l WHERE l.hotspot_id = h.id ORDER BY l.fetched_at DESC, l.id DESC LIMIT 1) AS last_heat,
              (SELECT heat FROM hotspot_heat_log l WHERE l.hotspot_id = h.id ORDER BY l.fetched_at DESC, l.id DESC LIMIT 1 OFFSET 1) AS prev_heat,
              (SELECT COUNT(*) FROM hotspot_heat_log l WHERE l.hotspot_id = h.id) AS log_count
       FROM hotspots h
       WHERE h.fetched_at IS NOT NULL
       ORDER BY h.fetched_at DESC
       LIMIT 400`
    )
    .all()

  const rising = rows
    .filter((r) => r.log_count >= 2 && r.prev_heat != null && r.prev_heat > 0)
    .map((r) => ({
      ...r,
      delta: r.last_heat - r.prev_heat,
      rate: ((r.last_heat - r.prev_heat) / r.prev_heat) * 100
    }))
    .filter((r) => r.delta > 0)
    .sort((a, b) => b.rate - a.rate)

  const { items, pagination } = paginateArray(rising, { page, perPage, offset })
  res.json({ ok: true, data: { items, pagination } })
})

export default router
