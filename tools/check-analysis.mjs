/**
 * postAnalysis 规则层的边界检查（no framework，直接跑）。
 *
 *   node tools/check-analysis.mjs
 *
 * 这些用例不是凭空想的，每一条都对应一次实测翻车：
 *   1. 负数混入 → 「Top1 占比 105%」这种鬼数字
 *   2. 基数极小（0 和 100）→ 输出「+8400%」，用户直接关页面
 *   3. 全部同值 → 硬造「最好/最差」
 *   4. 7 个星期几里挑最大最小 → 噪音被标成「较硬」
 *   5. 4 篇时集中度 → 一篇占 52% 就断言「结构偏脆」
 * 另外兜一条底：任何输出里都不许出现 NaN / Infinity / undefined。
 */
import { analyzePosts } from '../server/src/postAnalysis.js'

let failed = 0
const ok = (cond, name, extra = '') => {
  if (cond) {
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

const mk = (v, title, date, type = '', words = null, perf = 'mid') => ({
  title,
  published_at: date,
  primary_value: v,
  interactions: Math.round(v * 0.05),
  content_type: type,
  word_count: words,
  perf,
  interaction_rate: v > 0 ? 0.05 : undefined
})
const stats = (a) => ({ avg: a, best: { value: a }, worst: { value: 0 } })
const allText = (a) => JSON.stringify(a)

console.log('1) 负数混入')
{
  const a = analyzePosts(
    [
      mk(-500, '负数测试', '2026-10-06', '实测', 3000),
      mk(9000, '大爆款', '2026-10-05', '实测', 3000),
      mk(100, 'b', '2026-10-01', '观点', 1000),
      mk(0, 'a', '2026-10-01', '观点', 1000)
    ],
    stats(2150)
  )
  ok(a.dropped === 1, '负数被剔除并计数')
  ok(a.usable === 3, `usable=3（实际 ${a.usable}）`)
  ok(a.concentration && a.concentration.top_share <= 1, 'Top1 占比不超过 100%')
  ok(a.headline.includes('剔除'), 'headline 说明了剔除数量')
}

console.log('2) 基数极小')
{
  const a = analyzePosts(
    [
      mk(0, 'a', '2026-10-01', '观点', 1000),
      mk(100, 'b', '2026-10-01', '观点', 1000),
      mk(4000, 'c', '2026-10-05', '实测', 3000),
      mk(4500, 'd', '2026-10-06', '实测', 3000)
    ],
    stats(2150)
  )
  const t = allText(a)
  ok(!/\+8\d{3}%/.test(t), '不再出现 +8xxx% 这种荒唐百分比')
  ok(/差 [\d.]+ 倍/.test(t), '改用「差 N 倍」表达')
  ok(!a.findings.some((f) => f.detail.includes('NaN')), '文案里没有 NaN')
}

console.log('3) 组数多时的极值噪音')
{
  const vals = [980, 1020, 1040, 960, 1000, 1010, 990, 1030, 970, 1005, 995, 1015, 985, 1025]
  const rows = vals.map((v, i) =>
    mk(v, `噪音标题第${i}篇内容`, `2026-10-${String((i % 14) + 1).padStart(2, '0')}`, '观点', 1000)
  )
  const a = analyzePosts(rows, stats(1000))
  const wk = a.findings.find((f) => f.key === 'weekday')
  ok(!wk || wk.strength === 'weak', '星期维度的噪音差异不得标为 strong')
  ok(!a.findings.some((f) => f.strength === 'strong'), '整体没有 strong 结论')
  ok(a.headline.includes('没找到够硬的规律'), 'headline 诚实说明没有硬结论')
}

console.log('4) 小样本集中度')
{
  const a = analyzePosts(
    [mk(0, 'a', '2026-10-01'), mk(100, 'b', '2026-10-02'), mk(4000, 'c', '2026-10-05'), mk(4500, 'd', '2026-10-06')],
    stats(2150)
  )
  const c = a.findings.find((f) => f.key === 'concentration')
  ok(!c || c.strength === 'weak', '4 篇时的集中度只能是线索')
}

console.log('5) 全部同值')
{
  const a = analyzePosts([1, 2, 3, 4].map((i) => mk(1000, `一样的标题${i}`, `2026-10-0${i}`, '观点', 1000)), stats(1000))
  ok(!a.findings.some((f) => f.strength === 'strong'), '同值不产生 strong 结论')
  ok(!/NaN|Infinity/.test(allText(a)), '无 NaN / Infinity')
}

console.log('6) 空与全无效')
{
  ok(analyzePosts([], {}).usable === 0, '空数组 usable=0')
  const allBad = analyzePosts([mk(null, 'a', '2026-10-01'), mk(null, 'b', '2026-10-02')], {})
  ok(allBad.usable === 0 && allBad.dropped === 2, '全无效时全部计入 dropped')
  ok(allBad.headline.includes('没法比'), 'headline 说明无法比较')
}

console.log('7) 输出卫生（所有用例）')
{
  const cases = [
    analyzePosts([], {}),
    analyzePosts([mk(0, 'a', '2026-10-01'), mk(1, 'b', '2026-10-02')], {}),
    analyzePosts(
      [1, 2, 3, 4, 5, 6].map((i) => mk(i * 500, `标题${i}`, `2026-10-0${i}`, '实测', 3000)),
      stats(1500)
    )
  ]
  const dirty = cases
    .map(allText)
    .join('')
    .match(/NaN|Infinity|undefined|\[object Object\]/g)
  ok(!dirty, `输出无脏值${dirty ? `（${dirty.join(',')}）` : ''}`)
}

console.log(failed ? `\n失败 ${failed} 项` : '\n全部通过')
process.exit(failed ? 1 : 0)
