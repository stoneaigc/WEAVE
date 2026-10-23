import { Router } from 'express'
import db from '../db.js'
import { hoursAgoSql, nowSql } from '../time.js'
import { runAll, runSource, getLastRun, listSources, pruneHotspots, collectDaily, getDaily } from '../collector.js'
import { SOURCES, httpGet } from '../sources/registry.js'
import { normalizeConfig, validateConfig, parseWith } from '../sources/custom.js'
import { assertPublicUrl, assertHostResolvesPublic } from '../net.js'

/** 哪些源只有榜位、没有原生热度值（UI 要显示「#N」而不是换算出的假数字） */
const RANK_KEYS = new Set(SOURCES.filter((s) => s.heat_kind === 'rank').map((s) => s.key))
import { parsePaging, paginate, paginateArray } from '../paging.js'

const router = Router()

/** 源状态列表 */
router.get('/sources', (req, res) => {
  res.json({ ok: true, data: { sources: listSources(), lastRun: getLastRun() } })
})

/**
 * 自定义源地址校验（FR-07）。
 *
 * 两层：
 *   1. assertPublicUrl —— 纯静态，挡协议/ip/内网域名，每次请求都过一遍
 *   2. assertHostResolvesPublic —— 真解析一次 DNS，挡「域名 A 记录指向 127.0.0.1」
 *      只在**用户提交地址时**做（+checkDns），不放进每轮采集，省一次 DNS 往返
 */
async function safeUrl(raw, { checkDns = false } = {}) {
  const guard = assertPublicUrl(raw)
  if (!guard.ok) return guard
  if (checkDns) {
    const dns = await assertHostResolvesPublic(guard.hostname)
    if (!dns.ok) return dns
  }
  return { ok: true, url: guard.url }
}

/** 试采：抓一次、解析、回预览，不落库 */
router.post('/sources/test', async (req, res) => {
  const guard = await safeUrl(req.body?.url, { checkDns: true })
  if (!guard.ok) return res.status(400).json({ ok: false, error: guard.error })
  const url = guard.url

  const cfg = normalizeConfig(req.body?.config || {})
  const errs = validateConfig(cfg)
  if (errs.length) return res.status(400).json({ ok: false, error: errs.join('；') })

  const started = Date.now()
  const r = await httpGet(url)
  if (!r.ok) {
    // status 为 0 表示根本没发出去（超时 / 被 SSRF 拦截），这时不该显示 "HTTP 0"
    const reason = r.status ? `HTTP ${r.status} ${r.error || ''}`.trim() : r.error || '请求失败'
    return res.json({ ok: false, error: `请求失败：${reason}`, latencyMs: r.latencyMs })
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
router.post('/sources', async (req, res) => {
  const name = String(req.body?.name || '').trim()
  const platform = String(req.body?.platform || '').trim()
  if (!name || !platform) return res.status(400).json({ ok: false, error: '名称和平台都要填' })
  const guard = await safeUrl(req.body?.endpoint, { checkDns: true })
  if (!guard.ok) return res.status(400).json({ ok: false, error: guard.error })
  const endpoint = guard.url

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
router.put('/sources/:key', async (req, res) => {
  const row = db.prepare('SELECT * FROM sources WHERE key = ?').get(req.params.key)
  if (!row) return res.status(404).json({ ok: false, error: '源不存在' })
  if (row.builtin) return res.status(400).json({ ok: false, error: '内置源不支持修改' })

  const name = String(req.body?.name || row.name).trim()
  const platform = String(req.body?.platform || row.platform).trim()
  let endpoint = row.endpoint
  if (req.body?.endpoint) {
    const guard = await safeUrl(req.body.endpoint, { checkDns: true })
    if (!guard.ok) return res.status(400).json({ ok: false, error: guard.error })
    endpoint = guard.url
  }
  if (!endpoint) return res.status(400).json({ ok: false, error: '缺少接口地址' })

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

/**
 * AIHOT 每日日报：结构化的一天一份摘要（头条 + 分类板块）。
 *
 * 与热点榜是两个东西，所以单独一张表、单独一个接口：
 * 热点榜是「此刻谁最热」，日报是「这一天发生了什么」。
 * 贴图和日报类文案走这个接口拿素材，不用再去直连 AIHOT。
 */
router.get('/daily', (req, res) => {
  const date = String(req.query.date || '').trim()
  const report = getDaily(date)
  if (!report) {
    return res.json({
      ok: true,
      data: { report: null },
      message: '还没有 AI 日报快照，点「采集」拉一次'
    })
  }
  res.json({ ok: true, data: { report } })
})

/** 手动重拉一次日报（打破 6 小时新鲜窗口时用） */
router.post('/daily/collect', async (req, res) => {
  const r = await collectDaily({ force: true })
  if (!r.ok) return res.status(502).json({ ok: false, error: r.error })
  res.json({ ok: true, data: r, message: `已更新 ${r.date} 的 AI 日报` })
})

/** 上一次采集结果 */
router.get('/collect/status', (req, res) => {
  res.json({ ok: true, data: getLastRun() })
})

/**
 * 手动清理过期热点。不传天数则用默认保留期（HOTSPOT_RETENTION_DAYS，默认 30 天）。
 * 每轮采集会自动跑一次，这里留个口子给「想立刻瘦身」的场景。
 */
router.post('/prune', (req, res) => {
  const days = Number(req.body?.retention_days)
  try {
    const r = pruneHotspots(Number.isFinite(days) && days > 0 ? days : undefined)
    res.json({
      ok: true,
      data: r,
      message: `已清理 ${r.hotspots} 条过期热点、${r.logs} 条热度日志`
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/** meta_json 是 JSON 字符串；解析坏了就返回空对象，不能让整个列表接口挂掉 */
const safeParse = (s) => {
  if (!s) return {}
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** 新鲜窗口默认 24 小时：下榜超过一天的热点不该继续占着看板前排 */
const DEFAULT_WINDOW_HOURS = Number(process.env.HOTSPOT_WINDOW_HOURS || 24)
const MAX_WINDOW_HOURS = 24 * 30

/**
 * 解析新鲜窗口参数：
 *   window=all / 0  → 不限
 *   window=6        → 最近 6 小时
 *   缺省            → DEFAULT_WINDOW_HOURS
 */
function parseWindow(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return DEFAULT_WINDOW_HOURS
  if (s === 'all' || s === '0') return 0
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_WINDOW_HOURS) : DEFAULT_WINDOW_HOURS
}

/**
 * 热点流：默认只给最近一个「新鲜窗口」内被刷新过的条目，按归一化热度降序。
 *
 * 为什么必须过滤：热点是流逝的数据，每轮都在更新一批、下线一批。
 * 下线的条目不会自动消失，它们带着上一轮的 heat_norm 继续留在库里——
 * 时间一长，看板前排就被几天前的死热点占满，看上去"榜单不更新"。
 */
router.get('/list', (req, res) => {
  const { platform, source, q, sort = 'norm' } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 20 })

  const windowHours = parseWindow(req.query.window)

  // 窗口条件对所有统计口径生效，让「共 N 条」和用户看到的列表对得上；
  // 而 platform / q 这类筛选只作用于列表，统计保持不跳变
  const baseWhere = []
  const baseParams = []
  if (windowHours > 0) {
    baseWhere.push('fetched_at >= ?')
    baseParams.push(hoursAgoSql(windowHours))
  }

  const where = [...baseWhere]
  const params = [...baseParams]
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

  /*
   * 白名单而不是拼字符串：sort 直接来自 query，落不到表里的取值一律回落到默认，
   * 避免 ORDER BY 被外部输入带跑。
   * recent 用于「刚采到的一轮」视角——归一热度会稳定地把大源顶在前面，
   * 想看这轮新增了什么只能按采集时间排。
   */
  const ORDER_BY = {
    norm: 'heat_norm DESC, id ASC',
    raw: 'heat_raw DESC, id ASC',
    recent: 'fetched_at DESC, heat_norm DESC, id ASC'
  }
  const order = ORDER_BY[sort] || ORDER_BY.norm
  const { items, pagination } = paginate(db, {
    select:
      'id, platform, source_key, title, url, summary, heat_raw, heat_norm, peak_heat, rank_no, meta_json, first_seen_at, fetched_at',
    from: 'hotspots',
    where,
    params,
    order,
    page,
    perPage,
    offset
  })

  const statsWhere = baseWhere.length ? `WHERE ${baseWhere.join(' AND ')}` : ''
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COUNT(DISTINCT platform) AS platforms,
              COUNT(DISTINCT source_key) AS sources,
              MAX(fetched_at) AS last_fetched_at
       FROM hotspots ${statsWhere}`
    )
    .get(...baseParams)

  /*
   * 「覆盖平台 / 源」是两个维度，不是分数：6 / 7 里左边是平台数、右边是源数
   * （AIHOT 的两个源同属一个平台，所以平台数天然比源数少）。
   * 用户真正需要知道的是「哪个启用的源在这段窗口里一条都没出」——所以把名单算出来，
   * 前端只在名单非空时才提示；全出数时不显示，免得让人对着一个分数猜。
   *
   * 口径必须和上面的 stats 一致：stats 用的是 baseWhere，刻意不跟随平台/关键词筛选，
   * 所以这里也只按窗口判断，不能顺手加上 platform——否则筛了抖音之后，
   * 卡片上的源数还是 7、下面的「未出数」却凭空消失，两个数自相矛盾。
   *
   * 分母取自 sources 表的启用源，而不是写死 7——自定义源加进来后分母本来就会变。
   */
  const sub = baseWhere.map((c) => c.replace(/\bfetched_at\b/g, 'h.fetched_at')).join(' AND ')
  stats.missing_sources = db
    .prepare(
      `SELECT s.key, s.name
         FROM sources s
        WHERE s.enabled = 1
          AND NOT EXISTS (
            SELECT 1 FROM hotspots h
             WHERE h.source_key = s.key${sub ? ` AND ${sub}` : ''}
          )
        ORDER BY s.id`
    )
    .all(...baseParams)

  const byPlatform = db
    .prepare(
      `SELECT platform, COUNT(*) AS cnt FROM hotspots ${statsWhere} GROUP BY platform ORDER BY cnt DESC`
    )
    .all(...baseParams)

  /*
   * 全局概览数与上面的 stats 分开返回：stats 跟着筛选条件走（选了某个平台就只算那个平台），
   * 而「今日新增 / 待写选题 / 本周已发」是跨表的全局数，不该被热点筛选带偏。
   * 混在一起的话，用户筛了抖音之后会以为自己本周一篇没发。
   */
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  // 周一为一周起点：PRD 的「周产出 ≥3 篇」就是按自然周算的
  const startOfWeek = new Date(startOfToday)
  startOfWeek.setDate(startOfWeek.getDate() - ((startOfWeek.getDay() + 6) % 7))
  const overview = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM hotspots WHERE first_seen_at >= ?) AS today_new,
              (SELECT COUNT(*) FROM hotspots WHERE fetched_at >= ?)    AS today_refreshed,
              (SELECT COUNT(*) FROM topics  WHERE status = 'pending')  AS topics_pending,
              (SELECT COUNT(*) FROM topics  WHERE status IN ('selected','drafting')) AS topics_open,
              (SELECT COUNT(*) FROM drafts  WHERE status IN ('draft','ready')) AS drafts_open,
              /* 发布台账落地后，「本周已发」改用 publishes。
                 以前拿 drafts.status + updated_at 凑，两个毛病：
                 发完又改一次稿会把 published_at 顶到今天（旧文算进本周），
                 同一篇发两个平台只算一篇。台账按「一次发布一条」记，两个数才对得上。 */
              (SELECT COUNT(*) FROM publishes WHERE published_at >= ?) AS week_published`
    )
    .get(nowSql(startOfToday), nowSql(startOfToday), nowSql(startOfWeek))

  // meta 里是各源特有的附加字段（AIHOT 的来源名、原始信号数等）。
  // 转成对象下发，下游不必自己 parse JSON 字符串
  const itemsOut = items.map(({ meta_json, ...it }) => ({
    ...it,
    heat_kind: RANK_KEYS.has(it.source_key) ? 'rank' : 'value',
    meta: safeParse(meta_json)
  }))

  res.json({
    ok: true,
    data: {
      items: itemsOut,
      pagination,
      stats,
      byPlatform,
      overview,
      window: { hours: windowHours, all: windowHours === 0 }
    }
  })
})

/**
 * 飙升榜：拿每个热点最近两条热度日志比增速。
 * 只看有历史的热点（新进榜的没有对比基准，不能算"飙升"）。
 */
router.get('/rising', (req, res) => {
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 10 })
  // 与列表共用一套新鲜窗口：只拿最近一段时间内还在榜的热点算增速，
  // 否则一个两周前涨过、如今早已下榜的话题会长期挂在「飙升」里
  const windowHours = parseWindow(req.query.window)
  const cutoff = windowHours > 0 ? hoursAgoSql(windowHours) : null

  const rows = db
    .prepare(
      `SELECT h.id, h.platform, h.title, h.url, h.heat_raw, h.heat_norm,
              (SELECT heat FROM hotspot_heat_log l WHERE l.hotspot_id = h.id ORDER BY l.fetched_at DESC, l.id DESC LIMIT 1) AS last_heat,
              (SELECT heat FROM hotspot_heat_log l WHERE l.hotspot_id = h.id ORDER BY l.fetched_at DESC, l.id DESC LIMIT 1 OFFSET 1) AS prev_heat,
              (SELECT COUNT(*) FROM hotspot_heat_log l WHERE l.hotspot_id = h.id) AS log_count
       FROM hotspots h
       WHERE h.fetched_at IS NOT NULL
         AND (? IS NULL OR h.fetched_at >= ?)
       ORDER BY h.fetched_at DESC
       LIMIT 400`
    )
    .all(cutoff, cutoff)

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
