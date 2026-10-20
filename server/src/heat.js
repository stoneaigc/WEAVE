/**
 * 热度归一：按「指标族」校准，而不是按源。
 *
 * 旧做法是每个源内部算百分位，于是每个源的第一名必然 =100。
 * 源数（6）恰好接近看板头部的行数，结果前 7 条并列满分，
 * ORDER BY heat_norm DESC, id ASC 的兜底生效 —— 头部名次实际由入库先后决定，
 * 「按归一热度排序，跨源可比」这句承诺在最关键的位置不成立。
 *
 * 现在的做法：同一指标族的源放进同一把尺子比。
 * 用固定锚点而不是按本批数据取分位，有三个好处：
 *   1. 同一族两轮采集之间的分数可以直接比，不会因为本批多了几条就整体漂移；
 *   2. 某个源这轮没采到，不会连累别家的分数；
 *   3. 分数可解释 —— 说得出「为什么它是 62 分」。
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const round2 = (v) => Number(v.toFixed(2))

/**
 * 族标定。
 *  - lo / hi：log10(1 + raw) 的有效区间，低于 lo 记 0 分、高于 hi 记 100 分。
 *  - weight：族间权重。族内满分都是 100，乘上权重才是看板上的分。
 *
 * 用 log 而不是线性：头条 2200 万与 B站 117 万差 19 倍，
 * 线性映射会把 B站整族压成 0，等于直接判死刑。
 */
export const HEAT_FAMILIES = {
  // 播放 / 阅读量 —— B站、头条、抖音，量级同处百万到千万，客观可比
  reach: { lo: 5, hi: 8, weight: 1 },
  // 互动 / 信号 —— 澎湃点赞、AIHOT 信号数与策展分。单位互不相同，只能当弱信号
  engagement: { lo: 1, hi: 5, weight: 0.6 },
  // 榜位 —— 百度不发热度，只给名次，按名次换算并封顶
  rank: { step: 2.5, weight: 0.75 }
}

/**
 * 源 → 指标族。新增数据源必须在这里登记，
 * 否则退回「源内百分位」（行为与旧版一致，至少不会算错，只是不跨源可比）。
 */
export const SOURCE_FAMILY = {
  bilibili: 'reach',
  toutiao: 'reach',
  douyin: 'reach',
  thepaper: 'engagement',
  aihot_hot: 'engagement',
  aihot_items: 'engagement',
  baidu: 'rank'
}

/** 单条打分。family 必须已在 HEAT_FAMILIES 里定义 */
function scoreOne(family, heatRaw, rankNo) {
  if (family === 'rank') {
    const { step, weight } = HEAT_FAMILIES.rank
    const r = Number(rankNo) || 0
    // 第 1 位 100 分，每往后掉一位扣 step 分，扣到 0 为止
    const s = r > 0 ? clamp(100 - (r - 1) * step, 0, 100) : 0
    return round2(s * weight)
  }
  const { lo, hi, weight } = HEAT_FAMILIES[family]
  const raw = Math.max(0, Number(heatRaw) || 0)
  const lg = Math.log10(1 + raw)
  return round2(clamp((lg - lo) / (hi - lo), 0, 1) * 100 * weight)
}

/** 兜底：未登记族的源（含用户自定义源）仍按源内百分位算 */
function withinSourcePercentile(items) {
  const n = items.length
  if (n === 1) return [{ ...items[0], heat_norm: 100 }]
  const sorted = [...items].sort((a, b) => a.heat_raw - b.heat_raw)
  const rankOf = new Map()
  sorted.forEach((it, i) => rankOf.set(it, (i / (n - 1)) * 100))
  return items.map((it) => ({ ...it, heat_norm: round2(rankOf.get(it) ?? 0) }))
}

/**
 * 给一个源本轮的条目打分。
 * @param {Array} items 该源本轮解析出的条目
 * @param {string} sourceKey 源标识，用来查指标族
 */
export function normalizeHeat(items, sourceKey = '') {
  if (!items || !items.length) return items || []
  const family = SOURCE_FAMILY[sourceKey]
  if (!family) return withinSourcePercentile(items)
  return items.map((it) => ({ ...it, heat_norm: scoreOne(family, it.heat_raw, it.rank) }))
}

/**
 * 存量重算用：给库里已有的一行算新分。
 * 源未登记时返回 null，调用方跳过即可（保持旧值，与兜底逻辑一致）。
 */
export function rescoreRow(sourceKey, heatRaw, rankNo) {
  const family = SOURCE_FAMILY[sourceKey]
  if (!family) return null
  return scoreOne(family, heatRaw, rankNo)
}
