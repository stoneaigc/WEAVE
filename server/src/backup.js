/**
 * 数据库备份。
 *
 * 为什么必须有这个：README 里写着「这个文件就是你唯一的资产」，
 * 而在此之前没有任何自动备份 —— 单机工具最怕的就是库损坏或一次误删，
 * 且这类事故往往在你要找三个月前那篇稿子时才发现。
 *
 * 三个实现要点：
 *   1. 用 `VACUUM INTO` 而不是直接 copy 文件。库开着 WAL，
 *      直接复制 .db 拿到的是「主库 + 未合并的 -wal」的半个状态，
 *      恢复出来可能缺最后几轮采集。VACUUM INTO 由 SQLite 自己产出一份
 *      完整、已整理碎片、且不带 WAL 的独立副本。
 *   2. 文件名按日期，同一天重复备份覆盖而不是堆积 ——
 *      否则服务重启几次就堆出一堆同名不同分钟的副本，轮转时真正有价值的
 *      「前几天的版本」反而被挤掉。
 *   3. 本地产出后**再复制一份到异地目录**（见 OFFSITE 一节）。
 *      只做本地备份等于没备份：主库和备份同在一个 data/ 目录、同一块盘，
 *      磁盘故障、目录误删、一次 rm -rf 就把两边一起带走。
 */

import fs from 'node:fs'
import path from 'node:path'
import db, { DATA_DIR } from './db.js'

export const BACKUP_DIR = path.join(DATA_DIR, 'backups')
/** 保留份数。7 份 = 一周的回退窗口，够覆盖「上周改坏了这周才发现」 */
export const KEEP = Number(process.env.BACKUP_KEEP || 7)

const CONFIG_PATH = path.join(DATA_DIR, 'backup-config.json')

/** 超过这个天数没备份就在页面上告警。2 天 = 容忍一个周末没开服务 */
export const STALE_AFTER_DAYS = Number(process.env.BACKUP_STALE_DAYS || 2)

const pad = (n) => String(n).padStart(2, '0')

function quoteSql(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

export function todayStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 文件名时间戳 → 天龄。按文件名里的日期算而不是 mtime：复制会重置 mtime，
 *  那样一台机器看来「刚备份过」，其实内容是三天前的。 */
export function daysAgo(stamp, today = todayStamp()) {
  if (!stamp) return null
  const [y, m, d] = stamp.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  if (!y || !m || !d || !ty || !tm || !td) return null
  const left = Date.UTC(y, m - 1, d)
  const right = Date.UTC(ty, tm - 1, td)
  return Math.round((right - left) / 86400000)
}

const NAME_RE = /^content-hub-(\d{4}-\d{2}-\d{2})\.db$/

/* ------------------------------------------------------------------ *
 * 异地目录配置
 *
 * 为什么不入库：跟 publish-config / lark-config 一个道理，备份配置文件
 * 自己不能被备份带走。而且异地目录是「这台机器」的属性，换台机器路径不同，
 * 跟着库跑反而是错的。
 *
 * 环境变量 BACKUP_OFFSITE_DIR 支持多个，分隔符用**分号**不用冒号 ——
 * Windows 路径自带盘符冒号（E:\backup），用冒号分隔会被切成碎片。
 * ------------------------------------------------------------------ */

export function readOffsiteConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
      const list = Array.isArray(raw.offsite) ? raw.offsite : []
      return { offsite: list.map((d) => String(d || '').trim()).filter(Boolean) }
    }
  } catch {
    // 文件坏了就当没配，页面上会给提示，不要让读配置这件事炸掉备份流程
  }
  const env = String(process.env.BACKUP_OFFSITE_DIR || '').trim()
  return { offsite: env ? env.split(';').map((s) => s.trim()).filter(Boolean) : [] }
}

export function saveOffsiteConfig({ offsite, ensure = false } = {}) {
  const current = readOffsiteConfig()
  const list = Array.isArray(offsite)
    ? [...new Set(offsite.map((d) => String(d || '').trim()).filter(Boolean))]
    : current.offsite

  // ensure=true 才建目录。默认是**故意不自动创建**的：路径填错时静默 mkdir
  // 会在盘根底下生出一棵空目录树，用户以为配好了、其实一份都没同步过去。
  // 让它明确报「目录不存在」，比替他猜一次路径更诚实。
  const created = []
  if (ensure) {
    for (const dir of list) {
      if (fs.existsSync(dir)) continue
      try {
        fs.mkdirSync(dir, { recursive: true })
        created.push(dir)
      } catch (e) {
        return { ok: false, error: `无法创建目录 ${dir}：${e.message}` }
      }
    }
  }

  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ offsite: list }, null, 2), 'utf8')
  return { ok: true, offsite: list, created }
}

/* ------------------------------------------------------------------ *
 * 本地备份
 * ------------------------------------------------------------------ */

function listBackups(dir = BACKUP_DIR) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .reverse()
}

/** 超出保留份数的老备份删掉。只认自己产出的文件名，不动目录里的其他东西 */
function rotate(dir = BACKUP_DIR, keep = KEEP) {
  const files = listBackups(dir)
  let removed = 0
  for (const f of files.slice(keep)) {
    try {
      fs.unlinkSync(path.join(dir, f))
      removed++
    } catch (e) {
      console.warn(`[backup] 删除旧备份失败：${f} —— ${e.message}`)
    }
  }
  return removed
}

/* ------------------------------------------------------------------ *
 * 异地复制
 *
 * 为什么用 copyFileSync 而不是对着异地路径再 VACUUM INTO 一次：
 * 异地目标可能是网络盘/网盘同步目录，SQLite 直接在上面建库会写一整遍、
 * 中途断开就留下个坏文件；而本地这份已经是「完整且不带 WAL」的干净副本，
 * 复制它是等价的结果，也快得多。
 *
 * 为什么先写 .tmp 再 rename：写到一半被中断（网盘客户端退出、U 盘拔出）
 * 会在目录里留下一个大小不对但名字正确的文件 —— **半截备份比没备份更危险，
 * 因为它会说谎**：页面显示「今天已备份」，真要恢复时才发现打不开。
 * 先落临时名再原子改名，目录里要么没有要么就是一份完整的。
 * ------------------------------------------------------------------ */

function copyToOffsite(srcFile, dir) {
  const name = path.basename(srcFile)
  if (!fs.existsSync(dir)) {
    return { dir, ok: false, error: '目录不存在' }
  }
  try {
    fs.accessSync(dir, fs.constants.W_OK)
  } catch {
    return { dir, ok: false, error: '目录不可写' }
  }
  const target = path.join(dir, name)
  const tmp = `${target}.tmp`
  try {
    fs.copyFileSync(srcFile, tmp)
    const srcSize = fs.statSync(srcFile).size
    const tmpSize = fs.statSync(tmp).size
    if (srcSize !== tmpSize) {
      fs.unlinkSync(tmp)
      return { dir, ok: false, error: `复制后大小不一致（${srcSize} → ${tmpSize}）` }
    }
    if (fs.existsSync(target)) fs.unlinkSync(target)
    fs.renameSync(tmp, target)
    const removed = rotate(dir)
    return { dir, ok: true, file: target, size: srcSize, removed }
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {
      // 清理不成也就算了：留在那里的名字带 .tmp，既不会被轮转统计进去，
      // 也不会被 listBackups 当成有效备份
    }
    return { dir, ok: false, error: String(e.message || e) }
  }
}

/* ------------------------------------------------------------------ *
 * 对外入口
 * ------------------------------------------------------------------ */

/**
 * 备份一次（本地 + 异地）。
 * @param {{force?:boolean}} opts force=true 时覆盖当天已有备份，否则跳过
 * @returns {{ok:boolean, skipped?:boolean, file?:string, size?:number, removed?:number, offsite?:Array, error?:string}}
 */
export function backupNow({ force = false } = {}) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true })
    const file = path.join(BACKUP_DIR, `content-hub-${todayStamp()}.db`)

    if (fs.existsSync(file)) {
      if (!force) {
        // 已经跳过本地了，异地还是补一次 —— 上一次可能就是异地失败的那回
        return { ok: true, skipped: true, file, size: fs.statSync(file).size, offsite: syncOffsite(file) }
      }
      // VACUUM INTO 遇到已存在的文件会直接报错，所以先删再写
      fs.unlinkSync(file)
    }

    db.exec(`VACUUM INTO ${quoteSql(file)}`)
    const size = fs.statSync(file).size
    const removed = rotate()
    return { ok: true, file, size, removed, offsite: syncOffsite(file) }
  } catch (e) {
    return { ok: false, error: String(e.message || e) }
  }
}

/**
 * 把本地备份同步到每个异地目录。
 * 单个目标失败不影响其他目标，也不影响本地备份的成功定性 ——
 * 异地是为了兜底，不能因为兜底失败就把主流程判死，但必须如实报出来。
 */
export function syncOffsite(file) {
  const { offsite } = readOffsiteConfig()
  if (!offsite.length) return []
  const results = []
  for (const dir of offsite) {
    const r = copyToOffsite(file, dir)
    if (!r.ok) console.warn(`[backup] 异地备份失败 ${dir} —— ${r.error}`)
    results.push(r)
  }
  return results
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
  const off = r.offsite || []
  const bad = off.filter((x) => !x.ok)
  if (off.length) {
    console.log(`[backup] 异地 ${off.length - bad.length}/${off.length} 份成功`)
  }
  if (bad.length) {
    console.warn(`[backup] 异地失败了 ${bad.length} 个目标：${bad.map((x) => x.dir).join('、')}`)
  }
  return r
}

/**
 * 备份状态。页面上直接展示这几项：
 *   latest_days 天龄 —— 看「多久没备份了」，比看一个绝对时间直观
 *   stale       是否需要告警
 *   offsite     每个目标的实际情况，配了但失败也要看得见
 */
export function backupStatus() {
  const files = listBackups()
  const latest = files[0]
  const filePath = latest ? path.join(BACKUP_DIR, latest) : null
  const latestStamp = latest ? NAME_RE.exec(latest)?.[1] : null
  const latestDays = daysAgo(latestStamp)

  const { offsite } = readOffsiteConfig()
  const offsiteState = offsite.map((dir) => {
    const there = listBackups(dir)
    const name = there[0]
    if (!name) {
      return { dir, exists: fs.existsSync(dir), latest: null, latest_days: null, error: fs.existsSync(dir) ? '尚未同步' : '目录不存在' }
    }
    const stamp = NAME_RE.exec(name)?.[1] || null
    return {
      dir,
      exists: true,
      latest: name,
      latest_days: daysAgo(stamp),
      size: fs.statSync(path.join(dir, name)).size,
      error: daysAgo(stamp) === latestDays ? null : '落后于本地'
    }
  })

  return {
    dir: BACKUP_DIR,
    keep: KEEP,
    count: files.length,
    latest: latest || null,
    latest_stamp: latestStamp,
    latest_at: filePath ? fs.statSync(filePath).mtime.toISOString() : null,
    latest_days: latestDays,
    stale_after_days: STALE_AFTER_DAYS,
    stale: latestDays === null || latestDays > STALE_AFTER_DAYS,
    offsite: offsiteState,
    offsite_configured: offsite.length > 0,
    files
  }
}
