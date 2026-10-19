import crypto from 'node:crypto'
import db from './db.js'
import { SOURCES, httpGet } from './sources/registry.js'
import { loadCustomSources } from './sources/custom.js'

/**
 * 采集编排：串行跑各源 → 源内百分位归一 → 落库 → 写热度日志（供飙升榜）
 * 硬约束（来自定档结论）：
 *   1. 跨源量纲不可比，必须双存 heat_raw + heat_norm，看板按 norm 排
 *   2. 单源连续 3 次失败 → 熔断 30 分钟，不再浪费请求
 */

const FAIL_LIMIT = 3
const CIRCUIT_MINUTES = 30

const failCounts = new Map()

const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ')

function titleHash(t) {
  return crypto.createHash('md5').update(String(t || '').trim()).digest('hex').slice(0, 16)
}

function seedSources() {
  const upsert = db.prepare(
    `INSERT INTO sources (key, name, platform, type, endpoint, enabled, builtin)
     VALUES (@key, @name, @platform, 'http', @url, 1, 1)
     ON CONFLICT(key) DO UPDATE SET name = excluded.name, platform = excluded.platform,
       endpoint = excluded.endpoint, builtin = 1`
  )
  const tx = db.transaction((list) => list.forEach((s) => upsert.run(s)))
  tx(SOURCES)
}

/**
 * 源内百分位归一到 0–100。
 * 为什么不用 min-max 线性映射：头条 2053 万和 500 万之间只差 4 倍，
 * 但线性映射会把 500 万压到接近 0，等于把一半内容判死刑。百分位只关心「排第几」。
 */
function normalize(items) {
  const n = items.length
  if (n === 0) return items
  if (n === 1) return [{ ...items[0], heat_norm: 100 }]
  const sorted = [...items].sort((a, b) => a.heat_raw - b.heat_raw)
  const rankOf = new Map()
  sorted.forEach((it, i) => rankOf.set(it, (i / (n - 1)) * 100))
  return items.map((it) => ({ ...it, heat_norm: Number((rankOf.get(it) ?? 0).toFixed(2)) }))
}

function persist(sourceKey, platform, items) {
  const fetchedAt = nowSql()
  const find = db.prepare('SELECT id, peak_heat FROM hotspots WHERE platform = ? AND title_hash = ?')
  const insert = db.prepare(
    `INSERT INTO hotspots (platform, source_key, title, title_hash, url, summary, heat_raw, heat_norm, peak_heat, rank_no, first_seen_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const update = db.prepare(
    `UPDATE hotspots SET source_key = COALESCE(source_key, ?), url = ?, summary = COALESCE(?, summary),
       heat_raw = ?, heat_norm = ?, peak_heat = ?, rank_no = ?, fetched_at = ? WHERE id = ?`
  )
  const log = db.prepare('INSERT INTO hotspot_heat_log (hotspot_id, fetched_at, heat) VALUES (?, ?, ?)')

  let inserted = 0
  let updated = 0

  const tx = db.transaction(() => {
    for (const it of items) {
      if (!it.title) continue
      const hash = titleHash(it.title)
      const exist = find.get(platform, hash)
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
          fetchedAt,
          fetchedAt
        )
        log.run(info.lastInsertRowid, fetchedAt, it.heat_raw)
        inserted++
      }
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
    const items = normalize(
      raw.filter((x) => x && x.title).map((x) => ({ ...x, heat_raw: Number(x.heat_raw) || 0 }))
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
        ? new Date(Date.now() + CIRCUIT_MINUTES * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
        : null
    setStatus(key, circuit ? 'circuit' : 'error', { lastFetchedAt: nowSql(), circuitUntil: circuit })
    result = { key, platform: src.platform, name: src.name, ok: false, error: String(e.message || e), latencyMs: Date.now() - started }
  }
  return result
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
  lastRun = {
    startedAt: nowSql(),
    finishedAt: nowSql(),
    costMs: Date.now() - started,
    total: results.length,
    okCount,
    failCount: results.length - okCount,
    itemCount: results.reduce((a, r) => a + (r.count || 0), 0),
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
