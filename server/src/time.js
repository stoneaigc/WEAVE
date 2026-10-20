/**
 * 时间口径统一 —— 这个模块存在的原因是一次真实踩坑：
 *
 * 采集侧原本用 `toISOString()` 写 UTC，而其余所有表（topics / drafts / …）
 * 用的都是 SQLite 的 `datetime('now','localtime')`，也就是本地时间。
 * 两套口径混在一张库里，后果有三：
 *   1. 同一个"刚刚"在两个表里差 8 小时，UI 上显示得莫名其妙
 *   2. `needsCollect()` 把 UTC 串 replace 成 'T' 后交给 Date 解析，会被当成**本地时间**，
 *      凭空多出 8 小时，导致服务每次启动都误判数据过期、重复跑一轮全量采集
 *   3. 任何人再写新代码，都要猜眼前这个字段到底是哪种口径
 *
 * 结论：全库统一成本地时间的 'YYYY-MM-DD HH:MM:SS'（与 SQLite datetime('now','localtime') 一致），
 * 读写都走这里，不要在别处自己拼字符串。
 */

const pad = (n) => String(n).padStart(2, '0')

/**
 * 当前本地时间，格式 'YYYY-MM-DD HH:MM:SS'。
 * 刻意不用 toISOString（那是 UTC），也不用 toLocaleString（受 locale 影响、输出不稳定）。
 */
export function nowSql(date = new Date()) {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

/**
 * 把库里的 'YYYY-MM-DD HH:MM:SS' 解析成毫秒时间戳。
 *
 * 不能直接丢给 `new Date(str)`：带空格的格式不属于 ISO 8601，各引擎行为不一致
 * （有的当本地时间、有的当 UTC、有的直接 Invalid Date）。
 * 这里手动按**本地时间**组装，行为在所有 Node 版本上都确定。
 *
 * @returns {number} 毫秒时间戳；解析不出返回 NaN
 */
export function parseSqlTime(value) {
  if (value == null) return NaN
  if (value instanceof Date) return value.getTime()
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!m) return NaN
  const [, y, mo, d, h, mi, s] = m
  return new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s) || 0
  ).getTime()
}

/** 相对当前时间往前推 N 小时，返回 SQL 时间字符串（用于「新鲜窗口」过滤） */
export function hoursAgoSql(hours) {
  return nowSql(new Date(Date.now() - hours * 3600 * 1000))
}
