import crypto from 'node:crypto'
import db from './db.js'
import { nowSql, parseSqlTime, hoursAgoSql } from './time.js'
import { SOURCES, httpGet } from './sources/registry.js'
import { loadCustomSources } from './sources/custom.js'
import { normalizeHeat, SOURCE_FAMILY } from './heat.js'

/**
 * 采集编排：串行跑各源 → 按指标族打分 → 落库 → 写热度日志（供飙升榜）
 * 硬约束（来自定档结论）：
 *   1. 跨源量纲不可比，必须双存 heat_raw + heat_norm，看板按 norm 排
 *      （heat_raw 是原始事实，任何时候都能凭它重算 heat_norm，见 heat.js）
 *   2. 单源连续 3 次失败 → 熔断 30 分钟，不再浪费请求
 */

const FAIL_LIMIT = 3
const CIRCUIT_MINUTES = 30

const failCounts = new Map()

function titleHash(t) {
  return crypto.createHash('md5').update(String(t || '').trim()).digest('hex').slice(0, 16)
}

/** 源特有字段序列化。没有就存 NULL——不要为了「看起来有数据」塞个空对象进去 */
const metaOf = (it) => (it?.meta && Object.keys(it.meta).length ? JSON.stringify(it.meta) : null)

/**
 * 把内置源写进 sources 表。
 *
 * 幂等 upsert，每次采集前和读取源列表前都跑一遍。这么做是因为 sources 表
 * 是「代码定义 + 用户自定义」的混合物：内置源由 registry 说了算，代码升级
 * 加了一个源，老库就该自动多一行；而用户自建的源（builtin=0）不在这里管。
 *
 * 导出给 dataSync 复用：新机器刚灌完快照时还没起服务，需要用它把 7 个内置源补上。
 */
export function seedSources() {
  const upsert = db.prepare(
    `INSERT INTO sources (key, name, platform, type, endpoint, enabled, builtin)
     VALUES (@key, @name, @platform, 'http', @url, 1, 1)
     ON CONFLICT(key) DO UPDATE SET name = excluded.name, platform = excluded.platform,
       endpoint = excluded.endpoint, builtin = 1`
  )
  const tx = db.transaction((list) => list.forEach((s) => upsert.run(s)))
  tx(SOURCES)
}

function persist(sourceKey, platform, items) {
  const fetchedAt = nowSql()
  // 去重键必须是 (source_key, title_hash) 而不是 (platform, title_hash)：
  // AIHOT 两个源同属一个平台但量纲不同，按平台去重会让后采集的源直接覆盖先采集的条目，
  // 热度也跟着串味——「按源归一」就白做了。
  const find = db.prepare('SELECT id, peak_heat FROM hotspots WHERE source_key = ? AND title_hash = ?')
  const insert = db.prepare(
    `INSERT INTO hotspots (platform, source_key, title, title_hash, url, summary, heat_raw, heat_norm, peak_heat, rank_no, meta_json, first_seen_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const update = db.prepare(
    `UPDATE hotspots SET source_key = COALESCE(source_key, ?), url = ?, summary = COALESCE(?, summary),
       heat_raw = ?, heat_norm = ?, peak_heat = ?, rank_no = ?, meta_json = ?, fetched_at = ? WHERE id = ?`
  )
  const log = db.prepare('INSERT INTO hotspot_heat_log (hotspot_id, fetched_at, heat) VALUES (?, ?, ?)')
  // 本轮没刷新到的行 = 已经下榜；名次清空，分数跟着归零
  const clearStaleRank = db.prepare(
    `UPDATE hotspots SET rank_no = NULL, heat_norm = 0
     WHERE source_key = ? AND rank_no IS NOT NULL AND fetched_at < ?`
  )

  let inserted = 0
  let updated = 0

  const tx = db.transaction(() => {
    for (const it of items) {
      if (!it.title) continue
      const hash = titleHash(it.title)
      const exist = find.get(sourceKey, hash)
      if (exist) {
        const peak = Math.max(Number(exist.peak_heat) || 0, it.heat_raw)
        update.run(
          sourceKey,
          it.url || '',
          it.summary || null,
          it.heat_raw,
          it.heat_norm,
          peak,
          it.rank ?? null,
          metaOf(it),
          fetchedAt,
          exist.id
        )
        log.run(exist.id, fetchedAt, it.heat_raw)
        updated++
      } else {
        const info = insert.run(
          platform,
          sourceKey,
          String(it.title).trim().slice(0, 200),
          hash,
          it.url || '',
          it.summary || null,
          it.heat_raw,
          it.heat_norm,
          it.heat_raw,
          it.rank ?? null,
          metaOf(it),
          fetchedAt,
          fetchedAt
        )
        log.run(info.lastInsertRowid, fetchedAt, it.heat_raw)
        inserted++
      }
    }
    // 榜位会随每轮榜单重排。本轮没再出现的条目，它的名次已经失效，
    // 必须清掉——否则一个早就下榜的条目会一直挂着「第 1 位」，
    // 而 rank 族是拿名次算分的，等于用过期名次持续骗分。
    if (SOURCE_FAMILY[sourceKey] === 'rank') {
      clearStaleRank.run(sourceKey, fetchedAt)
    }
  })
  tx()
  return { inserted, updated }
}

function setStatus(key, status, extra = {}) {
  const row = db.prepare('SELECT id FROM sources WHERE key = ?').get(key)
  if (!row) return
  db.prepare(
    `UPDATE sources SET status = ?, last_fetched_at = ?, circuit_until = ? WHERE id = ?`
  ).run(status, extra.lastFetchedAt ?? null, extra.circuitUntil ?? null, row.id)
}

/** 内置源 + 用户自建源（FR-07），采集、归一、熔断对两者一视同仁 */
function allSources() {
  seedSources()
  return [...SOURCES, ...loadCustomSources()]
}

export async function runSource(key) {
  const src = allSources().find((s) => s.key === key)
  if (!src) return { key, ok: false, error: '未注册的源' }

  const row = db.prepare('SELECT * FROM sources WHERE key = ?').get(key)
  if (row && row.enabled === 0) return { key, ok: false, skipped: true, reason: '已停用' }
  if (row && row.circuit_until && new Date(row.circuit_until) > new Date()) {
    return { key, ok: false, skipped: true, reason: `熔断中（至 ${row.circuit_until}）` }
  }

  const started = Date.now()
  let result
  try {
    const res = await httpGet(src.url)
    if (!res.ok) throw new Error(`HTTP ${res.status || 0} ${res.error || ''}`.trim())
    const raw = src.parse(res) || []
    const items = normalizeHeat(
      raw.filter((x) => x && x.title).map((x) => ({ ...x, heat_raw: Number(x.heat_raw) || 0 })),
      key
    )
    if (!items.length) throw new Error('解析到 0 条，接口结构可能已变更')
    const { inserted, updated } = persist(key, src.platform, items)
    failCounts.set(key, 0)
    setStatus(key, 'ok', { lastFetchedAt: nowSql(), circuitUntil: null })
    result = {
      key,
      platform: src.platform,
      name: src.name,
      ok: true,
      count: items.length,
      inserted,
      updated,
      latencyMs: Date.now() - started
    }
  } catch (e) {
    const fails = (failCounts.get(key) || 0) + 1
    failCounts.set(key, fails)
    const circuit =
      fails >= FAIL_LIMIT
        ? nowSql(new Date(Date.now() + CIRCUIT_MINUTES * 60 * 1000))
        : null
    setStatus(key, circuit ? 'circuit' : 'error', { lastFetchedAt: nowSql(), circuitUntil: circuit })
    result = { key, platform: src.platform, name: src.name, ok: false, error: String(e.message || e), latencyMs: Date.now() - started }
  }
  return result
}

/**
 * 热点保留期：超过这个天数仍未被任何一轮采集刷新的，视为已彻底下榜的死数据。
 *
 * 为什么必须清理：热点是一直流逝的流数据，每轮采集都有一批新标题进来。
 * 只增不减的话，表会线性膨胀，而且下面「新鲜窗口」也压不住查询成本。
 */
const RETENTION_DAYS = Number(process.env.HOTSPOT_RETENTION_DAYS || 30)

/**
 * 清理过期热点。按 fetched_at 判断，而不是 first_seen_at ——
 * 后者是"第一次进榜"，一个长期霸榜的话题可能在很久以前首次出现，
 * 但最近一轮还在，那它仍然有效。
 */
export function pruneHotspots(retentionDays = RETENTION_DAYS) {
  if (!(retentionDays > 0)) return { hotspots: 0, logs: 0 }
  const cutoff = hoursAgoSql(retentionDays * 24)

  const tx = db.transaction(() => {
    // 先清孤儿日志：级联删除覆盖不到历史上已经失去父行的记录
    const orphans = db
      .prepare('DELETE FROM hotspot_heat_log WHERE hotspot_id NOT IN (SELECT id FROM hotspots)')
      .run().changes
    // hotspot_heat_log 外键带 ON DELETE CASCADE，删热点会连带删掉它的历史
    const logs = db
      .prepare(
        `DELETE FROM hotspot_heat_log
         WHERE hotspot_id IN (SELECT id FROM hotspots WHERE fetched_at IS NOT NULL AND fetched_at < ?)`
      )
      .run(cutoff).changes
    const hots = db
      .prepare('DELETE FROM hotspots WHERE fetched_at IS NOT NULL AND fetched_at < ?')
      .run(cutoff).changes
    return { hotspots: hots, logs: logs + orphans }
  })
  return tx()
}

/**
 * AIHOT 每日日报 —— 独立于热点榜的一类数据。
 *
 * 为什么必须另开一路：hot-topics 只给「榜单条目」，
 * 而 dailies/latest 给的是结构化日报 —— 当日头条 lead、收录时间窗口、
 * 按「模型发布 / 融资并购」等分类好的 sections。
 * 贴图、日报类文案依赖的正是这些，靠榜单条目拼不出来。
 *
 * 一天只更新一次，所以按 date 做幂等 upsert；同一天重复拉只会刷新内容，不会堆积。
 */
const DAILY_URL = 'https://aihot.virxact.com/api/v1/dailies/latest'
const DAILY_MIN_INTERVAL_MS =
  Number(process.env.DAILY_FRESH_HOURS || 6) * 3600 * 1000

/** ISO UTC → 本地时间 SQL 串，与其余表的口径保持一致 */
const isoToLocalSql = (iso) => {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : nowSql(d)
}

function dailyFresh(date) {
  const row = db.prepare('SELECT fetched_at FROM ai_daily WHERE date = ?').get(date)
  if (!row?.fetched_at) return false
  const t = parseSqlTime(row.fetched_at)
  return Number.isFinite(t) && Date.now() - t < DAILY_MIN_INTERVAL_MS
}

export async function collectDaily({ force = false } = {}) {
  const started = Date.now()
  const done = (ok, extra) => ({ ok, costMs: Date.now() - started, ...extra })

  try {
    // 先看库里有没有当天记录：有且 6 小时内拉过就直接跳过，省一个请求
    // （日报一天才变一次，跟着 60 分钟的采集轮每轮都打没必要）
    const probeRes = await httpGet(DAILY_URL)
    if (!probeRes.ok) throw new Error(`HTTP ${probeRes.status || 0} ${probeRes.error || ''}`.trim())
    const json = JSON.parse(probeRes.text)
    const report = json?.report
    if (!report?.date) throw new Error('响应里拿不到 report.date，接口结构可能已变更')

    if (!force && dailyFresh(report.date)) {
      return done(true, { date: report.date, skipped: true, reason: '当天快照仍新鲜' })
    }

    db.prepare(
      `INSERT INTO ai_daily (date, lead_title, lead_paragraph, window_start, window_end, generated_at, url, raw_json, fetched_at)
       VALUES (@date, @lead_title, @lead_paragraph, @window_start, @window_end, @generated_at, @url, @raw_json, @fetched_at)
       ON CONFLICT(date) DO UPDATE SET
         lead_title = excluded.lead_title,
         lead_paragraph = excluded.lead_paragraph,
         window_start = excluded.window_start,
         window_end = excluded.window_end,
         generated_at = excluded.generated_at,
         url = excluded.url,
         raw_json = excluded.raw_json,
         fetched_at = excluded.fetched_at`
    ).run({
      date: report.date,
      lead_title: report.lead?.title || null,
      lead_paragraph: report.lead?.leadParagraph || null,
      window_start: isoToLocalSql(report.windowStart),
      window_end: isoToLocalSql(report.windowEnd),
      generated_at: isoToLocalSql(report.generatedAt),
      url: report.links?.aihot || report.attribution?.url || null,
      raw_json: JSON.stringify(report),
      fetched_at: nowSql()
    })
    return done(true, { date: report.date, lead: report.lead?.title || '' })
  } catch (e) {
    return done(false, { error: String(e.message || e) })
  }
}

export function getDaily(date = '') {
  const row = date
    ? db.prepare('SELECT * FROM ai_daily WHERE date = ?').get(date)
    : db.prepare('SELECT * FROM ai_daily ORDER BY date DESC LIMIT 1').get()
  if (!row) return null

  // raw_json 可能上百 KB，默认不下发；调用方明确要 sections 时才解析
  let sections = []
  try {
    sections = JSON.parse(row.raw_json || '{}')?.sections || []
  } catch {
    sections = []
  }
  return {
    date: row.date,
    lead_title: row.lead_title,
    lead_paragraph: row.lead_paragraph,
    window_start: row.window_start,
    window_end: row.window_end,
    generated_at: row.generated_at,
    url: row.url,
    fetched_at: row.fetched_at,
    sections: sections.map((s) => ({
      label: s.label,
      items: (s.items || []).map((it) => ({
        title: it.title,
        summary: it.summary,
        source: it.source?.name || '',
        url: it.links?.original || it.links?.aihot || ''
      }))
    }))
  }
}

let lastRun = null

/** 串行跑全部源：并发只会招风控，且这里没有性能压力（全量 <2s） */
export async function runAll() {
  const started = Date.now()
  const results = []
  for (const s of allSources()) {
    results.push(await runSource(s.key))
  }
  const okCount = results.filter((r) => r.ok).length

  // 每轮采集后顺手清一遍过期数据，避免热点表只增不减
  let pruned = { hotspots: 0, logs: 0 }
  try {
    pruned = pruneHotspots()
  } catch (e) {
    console.warn('[collect] 清理过期热点失败：', e.message)
  }

  // AIHOT 日报单独走一路（有自己的新鲜度判断，坏了不能把整轮采集判失败）
  let daily = null
  try {
    daily = await collectDaily()
  } catch (e) {
    console.warn('[collect] 拉取 AI 日报失败：', e.message)
  }

  lastRun = {
    startedAt: nowSql(),
    finishedAt: nowSql(),
    costMs: Date.now() - started,
    total: results.length,
    okCount,
    failCount: results.length - okCount,
    itemCount: results.reduce((a, r) => a + (r.count || 0), 0),
    pruned,
    daily,
    results
  }
  return lastRun
}

export const getLastRun = () => lastRun

export function listSources() {
  seedSources()
  return db
    .prepare(
      `SELECT s.key, s.name, s.platform, s.endpoint, s.enabled, s.status, s.last_fetched_at, s.circuit_until,
              s.builtin, s.parser_json,
              (SELECT COUNT(*) FROM hotspots h WHERE h.source_key = s.key) AS item_count
       FROM sources s ORDER BY s.id`
    )
    .all()
}
