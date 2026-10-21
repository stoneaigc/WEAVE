/**
 * 数据库备份。
 *
 * 为什么必须有这个：README 里写着「这个文件就是你唯一的资产」，
 * 而在此之前没有任何自动备份 —— 单机工具最怕的就是库损坏或一次误删，
 * 且这类事故往往在你要找三个月前那篇稿子时才发现。
 *
 * 两个实现要点：
 *   1. 用 `VACUUM INTO` 而不是直接 copy 文件。库开着 WAL，
 *      直接复制 .db 拿到的是「主库 + 未合并的 -wal」的半个状态，
 *      恢复出来可能缺最后几轮采集。VACUUM INTO 由 SQLite 自己产出一份
 *      完整、已整理碎片、且不带 WAL 的独立副本。
 *   2. 文件名按日期，同一天重复备份覆盖而不是堆积 ——
 *      否则服务重启几次就堆出一堆同名不同分钟的副本，轮转时真正有价值的
 *      「前几天的版本」反而被挤掉。
 */

import fs from 'node:fs'
import path from 'node:path'
import db, { DATA_DIR } from './db.js'

export const BACKUP_DIR = path.join(DATA_DIR, 'backups')
/** 保留份数。7 份 = 一周的回退窗口，够覆盖「上周改坏了这周才发现」 */
export const KEEP = Number(process.env.BACKUP_KEEP || 7)

const pad = (n) => String(n).padStart(2, '0')

function quoteSql(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

export function todayStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return []
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('content-hub-') && f.endsWith('.db'))
    .sort()
    .reverse()
}

/** 超出保留份数的老备份删掉。只认自己产出的文件名，不动目录里的其他东西 */
function rotate() {
  const files = listBackups()
  let removed = 0
  for (const f of files.slice(KEEP)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, f))
      removed++
    } catch (e) {
      console.warn(`[backup] 删除旧备份失败：${f} —— ${e.message}`)
    }
  }
  return removed
}

/**
 * 备份一次。
 * @param {{force?:boolean}} opts force=true 时覆盖当天已有备份，否则跳过
 * @returns {{ok:boolean, skipped?:boolean, file?:string, size?:number, removed?:number, error?:string}}
 */
export function backupNow({ force = false } = {}) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    const file = path.join(BACKUP_DIR, `content-hub-${todayStamp()}.db`)

    if (fs.existsSync(file)) {
      if (!force) return { ok: true, skipped: true, file }
      // VACUUM INTO 遇到已存在的文件会直接报错，所以先删再写
      fs.unlinkSync(file)
    }

    db.exec(`VACUUM INTO ${quoteSql(file)}`)
    const size = fs.statSync(file).size
    const removed = rotate()
    return { ok: true, file, size, removed }
  } catch (e) {
    return { ok: false, error: String(e.message || e) }
  }
}

/** 启动时调一次：今天还没备份过就补一份，备份过就什么也不做 */
export function ensureDailyBackup() {
  const r = backupNow()
  if (!r.ok) {
    console.warn(`[backup] 自动备份失败：${r.error}`)
    return r
  }
  if (r.skipped) {
    console.log('[backup] 今日已有备份，跳过')
  } else {
    console.log(`[backup] 已备份 → ${path.basename(r.file)}（${(r.size / 1024).toFixed(0)}KB，清理 ${r.removed} 份旧备份）`)
  }
  return r
}

export function backupStatus() {
  const files = listBackups()
  const latest = files[0]
  const filePath = latest ? path.join(BACKUP_DIR, latest) : null
  return {
    dir: BACKUP_DIR,
    keep: KEEP,
    count: files.length,
    latest: latest || null,
    latest_at: filePath ? fs.statSync(filePath).mtime.toISOString() : null,
    files
  }
}
