/**
 * 跨机器数据同步：把「人工资产」导出成文本 JSON，交给 Git 搬运。
 *
 * 为什么不直接把 .db 提进仓库（哪怕仓库是私有的）：
 *
 *   1. SQLite 是二进制。Git 对二进制只能整份替换，没有行级 diff。
 *      两台机器各写一半时，`git merge` 只会报 conflict 让你二选一 ——
 *      选哪边都是丢另一边的稿子。文本 JSON 至少能看清冲突落在哪一行。
 *
 *   2. 体积不对等。实测本库 1016KB，其中 96% 是可再生的采集流水
 *      （hotspots 1106 行 + hotspot_heat_log 6610 行）；换台机器重采一轮
 *      约 1 秒就能回来。真正的人工资产只有 47.7KB。为 47.7KB 的内容
 *      同步 1MB 二进制，推一百次仓库就涨一百兆，而且每次都是整份重写。
 *
 *   3. 密钥代价不为零。data/ai-config.json 里是付费网关 Key，一旦进
 *      Git 历史就永久留痕（force push 也未必清干净）。而同步它几乎没有
 *      收益 —— 另一台机器在「AI 设置」页重配一次只要 30 秒。
 *      收益≈0、损失可能等于全额账单，所以密钥一律不经 Git。
 *
 * 于是策略是：**Git 搬人工资产，采集流水各机器自己重采，密钥各机器自己配。**
 */

import fs from 'node:fs'
import path from 'node:path'
import db, { DATA_DIR } from './db.js'
import { seedSources } from './collector.js'

/** 快照目录。放在仓库根 —— 它是要进 Git 的，和 data/ 刻意分开 */
export const SNAPSHOT_DIR = path.resolve(process.cwd(), 'snapshot')
export const SNAPSHOT_FILE = path.join(SNAPSHOT_DIR, 'content-hub-data.json')

export const FORMAT = 'weave-data-sync'
export const VERSION = 1

/**
 * 人工资产表：换机器必须带走的。
 * 每张表都装的不是「算得出来的东西」，而是你敲进去或 AI 生成出来的东西。
 */
export const CORE_TABLES = [
  'accounts', // 账号与其元信息
  'metrics', // 每期手工录入的表现数据（健康分的唯一来源，丢了没法补）
  'posts', // 单篇内容表现
  'diagnoses', // AI 诊断记录
  'diagnosis_items', // 诊断明细
  'topics', // 选题池
  'drafts', // 成稿正文
  'draft_versions', // 各平台适配稿
  'materials', // 补搜来的素材
  'notify_channels', // 通知渠道配置
  'schedules', // 定时任务配置
  'ai_daily', // AI 用量统计
  'sources' // 只有自定义源；内置源由 registry 决定，见 customSources()
]

/**
 * 可再生表：不进快照。
 * 这些换个环境重新采集/重新跑就有了，同步它们只会让仓库白涨体积。
 */
export const DERIVED_TABLES = ['hotspots', 'hotspot_heat_log', 'schedule_runs']

/**
 * sources 特殊处理：只搬自定义源。
 * 内置源是代码里的 registry 决定的，版本一升级就可能从 7 个变 8 个；
 * 拿旧快照整表覆盖会把新源的注册信息抹掉。
 */
const SOURCES_BUILTIN_COL = 'builtin'

function tableExists(name) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(name)
}

function safeTable(name) {
  // 表名不能参数化，用白名单阻断注入面
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`非法表名：${name}`)
  return `"${name}"`
}

/** 取某表所有列名 */
function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${safeTable(table)})`).all().map((c) => c.name)
}

/**
 * 表指纹：行数 + 时间戳列的最大值。
 *
 * 用途是回答「本地是不是有快照里没有的改动」——这是启发式判断，不是精确
 * 的版本向量：只看行数和最大时间戳，改了某行的正文但没改时间戳就看不出来。
 * 但它足以拦住最常见的事故：在家里写了一晚上，第二天手滑 import 把成果盖掉。
 */
/**
 * 自定义源行数。
 * 内置源不入快照，所以对比 sources 时必须只算自建的那部分 ——
 * 否则本地永远「多 7 行」，冲突检测会每次都误报。
 */
function countCustomSources() {
  if (!tableExists('sources')) return 0
  const cols = columnsOf('sources')
  if (!cols.includes(SOURCES_BUILTIN_COL)) return 0
  return db.prepare(`SELECT COUNT(*) AS n FROM sources WHERE ${SOURCES_BUILTIN_COL} = 0`).get().n
}

function fingerprint(table) {
  if (table === 'sources') return { count: countCustomSources(), max_ts: null }
  if (!tableExists(table)) return null
  const cols = columnsOf(table)
  const tsCols = cols.filter((c) => /(^|_)(at|time|date)$/i.test(c))
  const n = db.prepare(`SELECT COUNT(*) AS n FROM ${safeTable(table)}`).get().n
  let maxTs = null
  if (tsCols.length) {
    // 时间统一存成 'YYYY-MM-DD HH:MM:SS'，字典序等于时间序，可以直接比字符串
    const row = db
      .prepare(`SELECT MAX(${tsCols.map(safeIdent).join(', ')}) AS m FROM ${safeTable(table)}`)
      .get()
    maxTs = row ? row.m : null
  }
  return { count: n, max_ts: maxTs ?? null }
}

function safeIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`非法列名：${name}`)
  return `"${name}"`
}

/** topics 引用的那些 hotspot —— 只搬被引用的，是为了让外键不悬空 */
function collectHotspotRefs(core) {
  const ids = new Set()
  for (const [table, rows] of Object.entries(core)) {
    const cols = columnsOf(table)
    for (const c of cols) {
      if (!/hotspot/i.test(c)) continue
      for (const r of rows) {
        if (r[c] != null) ids.add(r[c])
      }
    }
  }
  if (!ids.size) return []
  const qs = [...ids].map(() => '?').join(',')
  return db.prepare(`SELECT * FROM hotspots WHERE id IN (${qs})`).all(...ids)
}

function customSources() {
  const cols = columnsOf('sources')
  const hasBuiltin = cols.includes(SOURCES_BUILTIN_COL)
  const sql = hasBuiltin
    ? `SELECT * FROM sources WHERE ${SOURCES_BUILTIN_COL} = 0`
    : 'SELECT * FROM sources'
  return db.prepare(sql).all()
}

/**
 * 导出快照。
 * @returns {{ok:boolean, file?:string, size?:number, counts?:object, error?:string}}
 */
export function exportSnapshot({ quiet = false } = {}) {
  try {
    const core = {}
    const counts = {}
    for (const t of CORE_TABLES) {
      if (!tableExists(t)) {
        if (!quiet) console.warn(`[sync] 表不存在，跳过：${t}`)
        continue
      }
      if (t === 'sources') continue // sources 走自定义源分支
      const rows = db.prepare(`SELECT * FROM ${safeTable(t)}`).all()
      core[t] = rows
      counts[t] = rows.length
    }

    const custom = customSources()
    core.sources = custom
    counts.sources = custom.length

    const refs = collectHotspotRefs(core)
    counts['hotspots(引用)'] = refs.length

    const total_rows = Object.values(counts).reduce((a, b) => a + b, 0)

    const payload = {
      format: FORMAT,
      version: VERSION,
      exported_at: new Date().toISOString(),
      node: process.version,
      /** 刻意不含任何密钥：另一台机器重配一次即可，代价远低于泄露 */
      excludes: ['ai-config.json', ...DERIVED_TABLES],
      counts,
      total_rows,
      tables: core,
      hotspot_refs: refs
    }

    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true })
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(payload, null, 2), 'utf8')
    const size = fs.statSync(SNAPSHOT_FILE).size
    return { ok: true, file: SNAPSHOT_FILE, size, counts, total_rows }
  } catch (e) {
    return { ok: false, error: String(e.message || e) }
  }
}

/** 读快照文件。不存在或格式不对都返回 {ok:false}，让调用方统一处理 */
export function readSnapshot() {
  if (!fs.existsSync(SNAPSHOT_FILE)) {
    return { ok: false, error: '快照不存在', hint: '先在写了数据的那台机器上跑 npm run data:export' }
  }
  let json
  try {
    json = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'))
  } catch (e) {
    return { ok: false, error: `快照不是合法 JSON：${e.message}` }
  }
  if (json?.format !== FORMAT) return { ok: false, error: `快照格式不对：${json?.format}` }
  if (json?.version !== VERSION) return { ok: false, error: `快照版本 ${json?.version}，本脚本只认 ${VERSION}` }
  return { ok: true, data: json }
}

/**
 * 判断本地是否有快照覆盖不了的改动。
 * @returns {{diverged:boolean, details:string[]}}
 */
export function detectDivergence(snapPayload) {
  const details = []
  let diverged = false

  for (const t of Object.keys(snapPayload.tables || {})) {
    const local = fingerprint(t)
    if (!local) continue
    const snapRows = snapPayload.tables[t].length

    if (local.count > snapRows) {
      diverged = true
      details.push(`${t}：本地 ${local.count} 行 > 快照 ${snapRows} 行`)
      continue
    }
    const snapMax = maxTsOf(snapPayload.tables[t])
    if (snapMax && local.max_ts && String(local.max_ts) > String(snapMax)) {
      diverged = true
      details.push(`${t}：本地最新时间 ${local.max_ts} 晚于快照 ${snapMax}`)
    }
  }
  return { diverged, details }
}

/** 从一组行里挑出时间戳列的最大值 */
function maxTsOf(rows) {
  if (!rows?.length) return null
  const cols = Object.keys(rows[0]).filter((c) => /(^|_)(at|time|date)$/i.test(c))
  let best = null
  for (const r of rows) {
    for (const c of cols) {
      const v = r[c]
      if (v == null) continue
      if (best === null || String(v) > String(best)) best = v
    }
  }
  return best
}

/** 导入前的安全副本。轮转逻辑只认 content-hub-*.db，所以它不会被自动清理 */
function safetyBackup() {
  fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true })
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const name = `before-import-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.db`
  const file = path.join(DATA_DIR, 'backups', name)
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  return file
}

/**
 * 用快照覆盖本地的核心数据。
 *
 * 先删后插的模式看着粗暴，但这是「单一写入者」纪律下唯一不会出错的做法：
 * 半合并会让两边都变成四不像。真正的安全网是导入前那份自动备份。
 *
 * @param {{force?:boolean}} opts
 */
export function importSnapshot({ force = false } = {}) {
  const snap = readSnapshot()
  if (!snap.ok) return snap
  const payload = snap.data

  if (!force) {
    const { diverged, details } = detectDivergence(payload)
    if (diverged) {
      return {
        ok: false,
        conflict: true,
        error: '本地有快照里没有的数据，已中止以免覆盖你的成果',
        details,
        hint: '确认要丢弃本地这些改动就加 --force；否则先在这台机器跑 npm run data:export 保住它'
      }
    }
  }

  let backupFile = null
  try {
    backupFile = safetyBackup()
  } catch (e) {
    return { ok: false, error: `导入前备份失败，出于安全考虑中止：${e.message}` }
  }

  // 内置源是代码定义的，快照里没有。先补上，否则新机器上「数据源」页是空的。
  try {
    seedSources()
  } catch (e) {
    return { ok: false, error: `注册内置源失败，已中止导入：${e.message}`, backup: backupFile }
  }

  const applied = {}
  try {
    db.exec('BEGIN')

    // 1. 先补正被引用的热点，避免 topics.hotspot_id 悬空
    for (const row of payload.hotspot_refs || []) {
      const cols = Object.keys(row)
      const sql = `INSERT OR REPLACE INTO hotspots (${cols.map(safeIdent).join(',')}) VALUES (${cols.map(() => '?').join(',')})`
      db.prepare(sql).run(cols.map((c) => row[c]))
    }

    // 2. 自定义源：删本地自定义源再灌入，内置源交给代码自己注册
    if (Array.isArray(payload.tables.sources)) {
      const cols = columnsOf('sources')
      if (cols.includes(SOURCES_BUILTIN_COL)) db.prepare(`DELETE FROM sources WHERE ${SOURCES_BUILTIN_COL} = 0`).run()
      else db.prepare('DELETE FROM sources').run()
      for (const row of payload.tables.sources) {
        const ks = Object.keys(row)
        db.prepare(
          `INSERT INTO sources (${ks.map(safeIdent).join(',')}) VALUES (${ks.map(() => '?').join(',')})`
        ).run(ks.map((k) => row[k]))
      }
    }

    // 3. 核心表全量替换。顺序按依赖关系从子表到父表，
    //    外键开了 ON DELETE CASCADE，删父表会顺带清掉残留子行
    const order = ['diagnosis_items', 'diagnoses', 'draft_versions', 'metrics', 'posts', 'topics', 'drafts', 'materials', 'accounts', 'notify_channels', 'schedules', 'ai_daily']
    for (const t of order) {
      const rows = payload.tables[t]
      if (!Array.isArray(rows) || !tableExists(t)) continue
      db.prepare(`DELETE FROM ${safeTable(t)}`).run()
      if (!rows.length) {
        applied[t] = 0
        continue
      }
      const cols = Object.keys(rows[0])
      // 快照可能来自旧版本，缺列就只插双方都有的列
      const localCols = columnsOf(t)
      const use = cols.filter((c) => localCols.includes(c))
      const stmt = db.prepare(
        `INSERT INTO ${safeTable(t)} (${use.map(safeIdent).join(',')}) VALUES (${use.map(() => '?').join(',')})`
      )
      for (const row of rows) stmt.run(use.map((c) => row[c]))
      applied[t] = rows.length
    }

    db.exec('COMMIT')
    return { ok: true, applied, backup: backupFile, exported_at: payload.exported_at }
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch (_) {
      /* 事务已经不在了就不用管 */
    }
    return {
      ok: false,
      error: `导入失败，数据库已回滚到导入前的状态：${e.message}`,
      backup: backupFile
    }
  }
}

/** 给 status 命令用：本地各表行数 */
export function localSummary() {
  const out = {}
  for (const t of [...CORE_TABLES, ...DERIVED_TABLES]) {
    if (!tableExists(t)) continue
    const r = fingerprint(t)
    out[t] = r
  }
  return out
}
