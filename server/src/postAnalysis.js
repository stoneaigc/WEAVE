/**
 * 单篇内容对比分析（FR-12.3）—— 纯规则、纯函数、不碰网络。
 *
 * 为什么不直接把单篇数据丢给模型问「哪类内容好」：
 * 手上只有「标题 + 日期 + 两个数字」，模型一定会回「标题要短、要有吸引力、
 * 保持更新频率」这种放之四海皆准的套话——听起来对，但跟你的号没关系。
 *
 * 所以分工是：这一层只负责把**能算的事实**算出来，每条结论都必须能追溯到
 * 「哪几篇、什么数、差多少」；AI 那一层只负责在事实之上做解读，不许另起炉灶。
 *
 * 三条自我约束：
 *   1. 样本不够就不给结论（默认 <4 篇只出事实不出判断，分组对比要求每组 ≥2 篇）
 *   2. 只说「A 组比 B 组高 X%」，不说「因为所以」——因果交给 AI 和人来判
 *   3. 数字全用中位数打底（单篇爆款会把均值带飞）
 */

const median = (a) => {
  if (!a.length) return null
  const s = [...a].sort((x, y) => x - y)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)

/** 中文标题按字符数算长度：'字数'.length 会把 emoji 算成 2，[...str] 才是真实字数 */
const chars = (s) => [...String(s || '')].length

const num = (n) => (Number.isFinite(n) ? Math.round(n) : null)

/** 差值比例，b 为 0 时给 null（不是 0，也不是 Infinity） */
const ratio = (a, b) => (b > 0 && Number.isFinite(a) ? (a - b) / b : null)

const fmtPct = (r) => (r == null ? '—' : `${r >= 0 ? '+' : ''}${Math.round(r * 100)}%`)

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function groupOf(list) {
  const vals = list.map((r) => r.primary_value).filter((v) => Number.isFinite(v))
  const rates = list.map((r) => r.interaction_rate).filter((v) => Number.isFinite(v))
  return {
    n: list.length,
    median: num(median(vals)),
    mean: num(mean(vals)),
    rate: rates.length ? Number((mean(rates) * 100).toFixed(2)) : null
  }
}

/** 星期几：用本地时间构造，别走 Date.parse（'2026-10-08' 会被当 UTC，早期踩过这个坑） */
function weekdayOf(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()
}

function daysBetween(a, b) {
  const pa = String(a || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  const pb = String(b || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!pa || !pb) return null
  const da = new Date(Number(pa[1]), Number(pa[2]) - 1, Number(pa[3]))
  const db = new Date(Number(pb[1]), Number(pb[2]) - 1, Number(pb[3]))
  return Math.round((da - db) / 86400000)
}

/** 标题特征：只挑「能明确判定」的几种，模糊的一律不加，避免制造假规律 */
const FEATURES = [
  { key: 'number', label: '标题含数字', test: (t) => /\d/.test(t) },
  { key: 'question', label: '标题带疑问/悬念', test: (t) => /[？?]|怎么|为什么|如何|是不是|到底/.test(t) },
  { key: 'review', label: '实测/复盘/清单类', test: (t) => /实测|评测|上手|对比|盘点|清单|复盘|踩坑/.test(t) }
]

/**
 * 分组对比：只在「至少两组各有 ≥2 篇」时给结论。
 *
 * 四条防自欺的规则，都是拿极端数据实测撞出来的：
 *   1. **charts 只画 n≥2 的组**。一篇一组的柱子纯噪音，画出来会让图看起来"维度很丰富"，
 *      实际每组只有一个人。实测 4 篇数据能画出 5 个维度、9 根柱子，全是幻觉。
 *   2. **组数越多，极值越可能是噪音**。7 个星期几里永远有"最好的那天"和"最差的那天"，
 *      这是数学必然而非规律。所以组数 ≥4 时抬高门槛：要求每组 ≥4 篇且差异 ≥35%。
 *   3. **降级原因必须说清是"样本少"还是"差异小"**。不管哪种都写"样本少，先当线索"，
 *      在差异本来就很小的时候就是在撒谎——用户会以为攒够样本就能出结论。
 *   4. **基数 ≤0 时不报百分比**。实测 0 和 100 两组的中位数是 50，跟 4250 一比就是
 *      "+8400%"，这种数字只会让人关掉页面。差距过大时改说"差几倍"。
 */
function compareGroups(key, title, groups, overallMedian, findings, charts, { unit = '', boolean = false } = {}) {
  const usable = groups.filter((g) => g.n >= 2 && g.median != null)
  charts[key] = usable.map((g) => ({
    label: g.label,
    n: g.n,
    median: g.median,
    delta: ratio(g.median, overallMedian)
  }))

  if (usable.length < 2) return

  const sorted = [...usable].sort((a, b) => b.median - a.median)
  const best = sorted[0]
  const worst = sorted[sorted.length - 1]
  if (best.median === worst.median) {
    findings.push({
      key,
      title: `${title}：各档没有明显差异`,
      detail: `各组中位数都是 ${best.median}${unit}，说明这个维度目前不起作用，不用刻意调整。`,
      evidence: usable.map((g) => `${g.label} ${g.n} 篇 / 中位 ${g.median}`).join('；'),
      strength: 'weak'
    })
    return
  }

  const r = ratio(best.median, worst.median)
  const evidence = usable.map((g) => `${g.label} ${g.n} 篇 / 中位 ${g.median}`).join('；')

  // 基数 ≤0 时比例没意义（0 做分母），差距过大时百分比也不好读
  const spreadText = () => {
    if (worst.median <= 0) return `差 ${best.median - worst.median}${unit}（基数为 0，比例无意义）`
    if (r > 5) return `差 ${(best.median / worst.median).toFixed(1)} 倍`
    return `相差 ${fmtPct(r)}`
  }

  const gcount = usable.length
  const needN = gcount >= 4 ? 4 : 3
  const needSpread = gcount >= 4 ? 0.35 : 0.15
  const minN = Math.min(best.n, worst.n)
  const nShort = minN < needN
  const flat = worst.median <= 0 || !(r >= needSpread)
  const strength = !nShort && !flat ? 'strong' : 'weak'
  const weakNote = nShort
    ? `有一组只有 ${minN} 篇（要 ${needN} 篇才敢下判断），先当线索。`
    : `差异只有 ${worst.median > 0 ? fmtPct(r) : '很小'}` +
      `${gcount >= 4 ? `，而 ${gcount} 个分组里挑最大最小本来就会有差距` : ''}，在噪音范围内，先当参考。`

  if (boolean) {
    const hit = groups.find((g) => g.label === '有')
    const miss = groups.find((g) => g.label === '无')
    const better = hit.median >= miss.median
    findings.push({
      key,
      title: `${title}：${better ? '带该特征的明显更好' : '带该特征的反而不如不带'}`,
      detail:
        `带该特征的 ${hit.n} 篇中位 ${hit.median}${unit}，不带的 ${miss.n} 篇中位 ${miss.median}${unit}，` +
        `${spreadText()}。` +
        (strength === 'weak' ? weakNote : ''),
      evidence,
      strength
    })
    return
  }

  findings.push({
    key,
    title: `${title}：「${best.label}」最好，「${worst.label}」最差`,
    detail:
      `「${best.label}」中位数 ${best.median}${unit}（${best.n} 篇），` +
      `「${worst.label}」中位数 ${worst.median}${unit}（${worst.n} 篇），${spreadText()}。` +
      (strength === 'weak' ? weakNote : ''),
    evidence,
    strength
  })
}

/**
 * @param {Array} rows 已带 perf / interaction_rate 的单篇列表
 * @param {Object} stats postStats() 的产出
 * @returns {{total:number, usable:number, dropped:number, reliable:boolean, headline:string, findings:Array, facts:Array, charts:Object, concentration:Object|null}}
 */
export function analyzePosts(rows, stats) {
  const all = rows || []
  /**
   * 负数一律不参与统计。阅读量/互动量是计数，负数只能是录错或接口被乱调，
   * 但一条 -500 就能把中位数带偏、还会让「Top1 占比」算出 105% 这种鬼数字。
   * 真实数据里不该出现，所以直接剔除而不是硬算——但要告诉用户剔了几条，
   * 否则他会觉得「我明明录了 6 篇，怎么只说 5 篇」。
   */
  const items = all.filter((r) => Number.isFinite(r.primary_value) && r.primary_value >= 0)
  const dropped = all.length - items.length

  if (!items.length) {
    return {
      total: all.length,
      usable: 0,
      dropped,
      reliable: false,
      headline: all.length
        ? `单篇主指标都缺失或填成了负数，没法比（共 ${all.length} 篇，已剔除 ${dropped} 篇）`
        : '还没有单篇记录',
      findings: [],
      facts: [],
      charts: {},
      concentration: null
    }
  }

  const overallMedian = num(median(items.map((r) => r.primary_value)))
  const findings = []
  const facts = []
  const charts = {}

  // ---- 1. 标题长度 ----
  const lenGroups = [
    { label: '≤12 字', test: (n) => n <= 12 },
    { label: '13–22 字', test: (n) => n > 12 && n <= 22 },
    { label: '≥23 字', test: (n) => n > 22 }
  ].map((g) => ({
    label: g.label,
    ...groupOf(items.filter((r) => g.test(chars(r.title))))
  }))
  compareGroups('titleLen', '标题长度', lenGroups, overallMedian, findings, charts, { unit: '' })

  // ---- 2. 标题特征（含数字 / 疑问 / 实测类）----
  for (const f of FEATURES) {
    const hit = items.filter((r) => f.test(String(r.title || '')))
    const miss = items.filter((r) => !f.test(String(r.title || '')))
    if (hit.length < 2 || miss.length < 2) continue // 一边不到 2 篇就没得比
    const h = { label: '有', ...groupOf(hit) }
    const m = { label: '无', ...groupOf(miss) }
    compareGroups(`feat_${f.key}`, f.label, [h, m], overallMedian, findings, charts, { boolean: true })
  }

  // ---- 3. 发布星期 ----
  const byWeek = new Map()
  for (const r of items) {
    const w = weekdayOf(r.published_at)
    if (w == null) continue
    if (!byWeek.has(w)) byWeek.set(w, [])
    byWeek.get(w).push(r)
  }
  if (byWeek.size >= 2) {
    const wkGroups = [...byWeek.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([w, list]) => ({ label: WEEK[w], ...groupOf(list) }))
    compareGroups('weekday', '发布星期', wkGroups, overallMedian, findings, charts)
  }

  // ---- 4. 发布间隔（更新节奏）----
  const withDate = items
    .filter((r) => weekdayOf(r.published_at) != null)
    .sort((a, b) => String(a.published_at).localeCompare(String(b.published_at)))
  if (withDate.length >= 3) {
    const gaps = []
    for (let i = 1; i < withDate.length; i++) {
      const d = daysBetween(withDate[i].published_at, withDate[i - 1].published_at)
      if (d != null) gaps.push({ gap: d, post: withDate[i] })
    }
    const gapGroups = [
      { label: '间隔 ≤3 天', test: (g) => g <= 3 },
      { label: '4–7 天', test: (g) => g > 3 && g <= 7 },
      { label: '>7 天', test: (g) => g > 7 }
    ].map((g) => ({ label: g.label, ...groupOf(gaps.filter((x) => g.test(x.gap)).map((x) => x.post)) }))
    compareGroups('gap', '发布间隔', gapGroups, overallMedian, findings, charts)
  }

  // ---- 5. 爆款 vs 低迷的互动率：区分「流量问题」和「内容问题」----
  const high = items.filter((r) => r.perf === 'high')
  const low = items.filter((r) => r.perf === 'low')
  if (high.length && low.length) {
    const hr = mean(high.map((r) => r.interaction_rate).filter((v) => Number.isFinite(v)))
    const lr = mean(low.map((r) => r.interaction_rate).filter((v) => Number.isFinite(v)))
    if (hr != null && lr != null) {
      const diff = hr - lr
      /**
       * 各 2 篇就给 strong 太松：4 篇里 2 爆 2 低，任意两篇的差异都能"显著"。
       * 要 3/3 才算硬。另外这里是**相关不是因果**——「互动率高」只能说明
       * 更可能是内容差异，不能断言"这类内容更成立"，措辞必须留余地。
       */
      const solid = high.length >= 3 && low.length >= 3
      const flowProblem = diff <= 0.005
      const title = flowProblem
        ? '爆款互动率并不比低迷稿高 → 更像流量问题'
        : '爆款互动率更高 → 更像内容差异而非流量差异'
      findings.push({
        key: 'engagement',
        title: solid ? title : `${title}（样本少：${high.length}/${low.length} 篇）`,
        detail: flowProblem
          ? `爆款互动率 ${(hr * 100).toFixed(1)}%，低迷稿 ${(lr * 100).toFixed(1)}%，基本持平。\
读者进来之后的认可度差不多，差距更可能产生在「有没有被推出去 / 有没有人点进来」，\
下一步优先调选题与标题（分发侧），而不是重写内容本身。`
          : `爆款互动率 ${(hr * 100).toFixed(1)}%，低迷稿 ${(lr * 100).toFixed(1)}%，高 ${(diff * 100).toFixed(1)} 个百分点。\
在流量差这么多的前提下互动率还更高，更像内容本身存在差异，值得复刻其结构而不是只换标题` +
            `${solid ? '。' : '；但样本只有这么多，先当线索。'}`,
        evidence: `爆款 ${high.length} 篇均值 ${(hr * 100).toFixed(1)}%；低迷 ${low.length} 篇均值 ${(lr * 100).toFixed(1)}%`,
        strength: solid ? 'strong' : 'weak'
      })
    }
  }

  // ---- 6. 头部集中度：是不是靠一篇撑起来的 ----
  let concentration = null
  const sum = items.reduce((a, r) => a + (r.primary_value || 0), 0)
  const top = items.reduce((a, b) => ((a?.primary_value || 0) >= (b?.primary_value || 0) ? a : b))
  if (sum > 0 && items.length >= 3) {
    // 负数已在入口剔除，share 理论上不会 >1；clamp 一次当保险，别哪天回归了再出 105%
    const share = Math.min(1, (top.primary_value || 0) / sum)
    concentration = { top_share: Number(share.toFixed(3)), top_title: top.title, top_value: top.primary_value }
    if (share >= 0.4) {
      /**
       * 集中度对样本量极其敏感：4 篇里均匀分布本来就有 25%，一篇占 52% 在
       * 4 篇里是常态而非病态。样本少于 6 篇时说「结构偏脆」等于把随机波动当结论，
       * 所以降级成线索，并直接告诉用户攒到多少篇再看。
       */
      const solidConc = items.length >= 6
      findings.push({
        key: 'concentration',
        title: solidConc ? '总量靠单篇撑着，结构偏脆' : `总量靠单篇撑着，结构偏脆（只有 ${items.length} 篇，先当线索）`,
        detail: `最高一篇「${top.title}」占了全部主指标的 ${Math.round(share * 100)}%（${top.primary_value}/${sum}）。\
这种情况下均值会骗人：去掉这一篇，其余稿子的实际水平要低得多。看整体表现时优先看中位数 ${overallMedian}。` +
          (solidConc ? '' : `\n（${items.length} 篇里一篇占大头很常见，攒到 6 篇以上再看集中度才有意义。）`),
        evidence: `Top1 占比 ${Math.round(share * 100)}%，共 ${items.length} 篇`,
        strength: solidConc ? 'strong' : 'weak'
      })
    }
  }

  // ---- 7. 字数（有填才分析）----
  const withWords = items.filter((r) => Number.isFinite(r.word_count) && r.word_count > 0)
  if (withWords.length >= 4) {
    const wGroups = [
      { label: '<1200 字', test: (w) => w < 1200 },
      { label: '1200–2500 字', test: (w) => w >= 1200 && w <= 2500 },
      { label: '>2500 字', test: (w) => w > 2500 }
    ].map((g) => ({ label: g.label, ...groupOf(withWords.filter((r) => g.test(r.word_count))) }))
    compareGroups('wordCount', '篇幅', wGroups, num(median(withWords.map((r) => r.primary_value))), findings, charts)
  }

  // ---- 8. 内容类型（有填才分析，这是最值钱的一维）----
  const withType = items.filter((r) => String(r.content_type || '').trim())
  if (withType.length >= 4) {
    const byType = new Map()
    for (const r of withType) {
      const k = String(r.content_type).trim()
      if (!byType.has(k)) byType.set(k, [])
      byType.get(k).push(r)
    }
    if (byType.size >= 2) {
      const tGroups = [...byType.entries()].map(([k, list]) => ({ label: k, ...groupOf(list) }))
      compareGroups(
        'contentType',
        '内容类型',
        tGroups,
        num(median(withType.map((r) => r.primary_value))),
        findings,
        charts
      )
    }
  }

  // 排序：强结论在前，弱的垫后；同为强结论时，「某维度怎么调」比「结构偏脆」更可执行，所以后者靠后
  const RANK = { concentration: 2, engagement: 1 }
  findings.sort((a, b) => {
    const s = (f) => (f.strength === 'strong' ? 0 : 10) + (RANK[f.key] || 0)
    return s(a) - s(b)
  })

  const strong = findings.filter((f) => f.strength === 'strong')
  const reliable = items.length >= 4 && strong.length > 0

  // 剔除了几篇必须说，否则用户会问「我明明录了 6 篇，怎么只说 5 篇」
  const dropNote = dropped ? `（另有 ${dropped} 篇主指标缺失或为负，已剔除）` : ''
  const headline = items.length < 4
    ? `只有 ${items.length} 篇可用数据${dropNote}，样本太少，下面只当线索看，别当结论`
    : strong.length
      ? `基于 ${items.length} 篇${dropNote}：${strong[0].title}`
      : `基于 ${items.length} 篇${dropNote}：暂时没找到够硬的规律（各维度差异都在噪音范围内）`

  // 给 AI 的事实清单：一行一条，数字齐全，便于要求它「必须引用」
  facts.push(`共 ${items.length} 篇有效单篇，主指标中位数 ${overallMedian}，均值 ${stats?.avg ?? '—'}`)
  if (dropped) facts.push(`另有 ${dropped} 篇主指标缺失或为负数，已剔除不参与统计`)
  facts.push(`最好 ${stats?.best?.value ?? '—'}，最差 ${stats?.worst?.value ?? '—'}`)
  for (const f of findings) facts.push(`${f.title}｜${f.evidence}`)
  if (concentration) facts.push(`Top1 占比 ${Math.round(concentration.top_share * 100)}%`)

  return {
    total: all.length,
    usable: items.length,
    dropped,
    reliable,
    headline,
    findings,
    facts,
    charts,
    concentration
  }
}
