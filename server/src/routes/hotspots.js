import { Router } from 'express'
import db from '../db.js'
import { runAll, runSource, getLastRun, listSources } from '../collector.js'
import { SOURCES, httpGet } from '../sources/registry.js'
import { normalizeConfig, validateConfig, parseWith } from '../sources/custom.js'

/** 哪些源只有榜位、没有原生热度值（UI 要显示「#N」而不是换算出的假数字） */
const RANK_KEYS = new Set(SOURCES.filter((s) => s.heat_kind === 'rank').map((s) => s.key))
import { parsePaging, paginate, paginateArray } from '../paging.js'

const router = Router()

/** 源状态列表 */
router.get('/sources', (req, res) => {
  res.json({ ok: true, data: { sources: listSources(), lastRun: getLastRun() } })
})

/**
 * 自定义源（FR-07）：只接受 http(s)，别让本机去读 file:// 之类的东西
 */
function safeUrl(u) {
  const s = String(u || '').trim()
  if (!/^https?:\/\//i.test(s)) return null
  return s
}

/** 试采：抓一次、解析、回预览，不落库 */
router.post('/sources/test', async (req, res) => {
  const url = safeUrl(req.body?.url)
  if (!url) return res.status(400).json({ ok: false, error: '接口地址必须是 http(s) 开头' })

  const cfg = normalizeConfig(req.body?.config || {})
  const errs = validateConfig(cfg)
  if (errs.length) return res.status(400).json({ ok: false, error: errs.join('；') })

  const started = Date.now()
  const r = await httpGet(url)
  if (!r.ok) {
    return res.json({
      ok: false,
      error: `请求失败：HTTP ${r.status || 0} ${r.error || ''}`.trim(),
      latencyMs: r.latencyMs
    })
  }
  const p = parseWith(cfg, r.text)
  if (!p.ok) return res.json({ ok: false, error: p.error, latencyMs: r.latencyMs })

  res.json({
    ok: true,
    data: { count: p.items.length, preview: p.items.slice(0, 5), latencyMs: Date.now() - started },
    message: `解析到 ${p.items.length} 条，耗时 ${Date.now() - started}ms`
  })
})

/** 新建自定义源 */
router.post('/sources', (req, res) => {
  const name = String(req.body?.name || '').trim()
  const platform = String(req.body?.platform || '').trim()
  const endpoint = safeUrl(req.body?.endpoint)
  if (!name || !platform) return res.status(400).json({ ok: false, error: '名称和平台都要填' })
  if (!endpoint) return res.status(400).json({ ok: false, error: '接口地址必须是 http(s) 开头' })

  const cfg = normalizeConfig(req.body?.config || {})
  const errs = validateConfig(cfg)
  if (errs.length) return res.status(400).json({ ok: false, error: errs.join('；') })

  const key = `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  db.prepare(
    `INSERT INTO sources (key, name, platform, type, endpoint, enabled, builtin, parser_json)
     VALUES (?, ?, ?, 'http', ?, 1, 0, ?)`
  ).run(key, name, platform, endpoint, JSON.stringify(cfg))

  res.json({ ok: true, data: { key }, message: '已添加，点「采集」试跑一次' })
})

/** 改自定义源（内置源不让改，改了也会被 seed 覆盖回去） */
router.put('/sources/:key', (req, res) => {
  const row = db.prepare('SELECT * FROM sources WHERE key = ?').get(req.params.key)
  if (!row) return res.status(404).json({ ok: false, error: '源不存在' })
  if (row.builtin) return res.status(400).json({ ok: false, error: '内置源不支持修改' })

  const name = String(req.body?.name || row.name).trim()
  const platform = String(req.body?.platform || row.platform).trim()
  const endpoint = req.body?.endpoint ? safeUrl(req.body.endpoint) : row.endpoint
  if (!endpoint) return res.status(400).json({ ok: false, error: '接口地址必须是 http(s) 开头' })

  const cfg = normalizeConfig(req.body?.config ?? JSON.parse(row.parser_json || '{}'))
  const errs = validateConfig(cfg)
  if (errs.length) return res.status(400).json({ ok: false, error: errs.join('；') })

  db.prepare('UPDATE sources SET name = ?, platform = ?, endpoint = ?, parser_json = ? WHERE key = ?').run(
    name,
    platform,
    endpoint,
    JSON.stringify(cfg),
    req.params.key
  )
  res.json({ ok: true, message: '已保存' })
})

/** 删自定义源：连它采来的热点一起清掉，免得看板留着没人维护的数据 */
router.delete('/sources/:key', (req, res) => {
  const row = db.prepare('SELECT * FROM sources WHERE key = ?').get(req.params.key)
  if (!row) return res.status(404).json({ ok: false, error: '源不存在' })
  if (row.builtin) return res.status(400).json({ ok: false, error: '内置源不能删除，可以停用' })

  const info = db.prepare('DELETE FROM hotspots WHERE source_key = ?').run(req.params.key)
  db.prepare('DELETE FROM sources WHERE key = ?').run(req.params.key)
  res.json({ ok: true, data: { removedHotspots: info.changes }, message: '已删除' })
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
      'id, platform, source_key, title, url, summary, heat_raw, heat_norm, peak_heat, rank_no, first_seen_at, fetched_at',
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

  const itemsOut = items.map((it) => ({
    ...it,
    heat_kind: RANK_KEYS.has(it.source_key) ? 'rank' : 'value'
  }))

  res.json({ ok: true, data: { items: itemsOut, pagination, stats, byPlatform } })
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
