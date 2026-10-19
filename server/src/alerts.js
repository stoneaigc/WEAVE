/**
 * 异常预警（FR-14）：纯规则巡检，不调 AI。
 *
 * 为什么做成「实时算」而不是「定时巡检写表」？
 * 指标是手动录的，录入频率低（周更），写一张 alerts 表就要处理
 * 「什么时候过期」「重复录入怎么去重」「改了历史数据要不要回填」三件事。
 * 而预警结论完全由指标序列决定 —— 实时算天然与数据一致，没有过期问题。
 * 录入即巡检，等价于 PRD 里「每次指标录入时执行」的触发条件。
 *
 * 阈值集中在这里，方便以后按账号调。
 */

export const THRESHOLDS = {
  dropRatio: 0.5, // 主指标环比降幅达到 50% 即预警
  fansLossMin: 1 // 掉粉至少掉 1 人才提示，避免 0 的噪声
}

const pct = (n) => `${(n * 100).toFixed(1)}%`

/**
 * @param {Array} rows  按时间升序的指标快照
 * @param {Object} account  账号行（读 flag / flag_note）
 * @returns {Array<{code, level, title, reason, detail}>}
 */
export function detectAlerts(rows = [], account = {}) {
  const alerts = []

  // 手动标记：限流 / 违规。与指标无关，只要有标记就报
  if (account.flag) {
    alerts.push({
      code: 'flagged',
      level: 'danger',
      title: account.flag === 'violation' ? '已标记违规' : '已标记疑似限流',
      reason: account.flag_note || '手动标记，需人工核实平台通知',
      detail: '该标记为人工录入，取消标记后预警消失'
    })
  }

  if (!rows || rows.length < 2) return alerts

  const cur = rows[rows.length - 1]
  const prev = rows[rows.length - 2]

  // 1. 掉粉：粉丝是累计量，看净增
  if (cur.fans_total != null && prev.fans_total != null) {
    const gain = cur.fans_total - prev.fans_total
    if (gain < 0 && Math.abs(gain) >= THRESHOLDS.fansLossMin) {
      alerts.push({
        code: 'fans_loss',
        level: 'danger',
        title: '掉粉',
        reason: `本期粉丝净增 ${gain}（${prev.fans_total} → ${cur.fans_total}）`,
        detail: '连续掉粉通常意味着内容方向或发布节奏出了问题，优先看本期内容表现'
      })
    }
  }

  // 2. 主指标环比骤降
  if (prev.value > 0 && cur.value != null) {
    const drop = (prev.value - cur.value) / prev.value
    if (drop >= THRESHOLDS.dropRatio) {
      alerts.push({
        code: 'metric_drop',
        level: 'danger',
        title: `${cur.primary_metric || '主指标'}骤降`,
        reason: `环比下降 ${pct(drop)}（${prev.value} → ${cur.value}）`,
        detail: drop >= 0.8 ? '降幅超过 80%，高度疑似限流或违规，建议核对平台通知' : '降幅超过 50%，先排除选题与标题因素'
      })
    }
  }

  // 3. 互动率连续 2 期下滑（需要 3 期才能判断「连续」）
  if (rows.length >= 3) {
    const rates = rows.slice(-3).map((r) => (r.value > 0 ? (r.interactions || 0) / r.value : null))
    if (rates.every((x) => x != null)) {
      const [a, b, c] = rates
      if (c < b && b < a) {
        alerts.push({
          code: 'interaction_slide',
          level: 'warn',
          title: '互动率连续 2 期下滑',
          reason: `${pct(a)} → ${pct(b)} → ${pct(c)}`,
          detail: '互动率比绝对量更敏感，连续下滑往往是内容共鸣变弱的早期信号'
        })
      }
    }
  }

  // 危险在前，方便前端只取第一条做摘要
  const order = { danger: 0, warn: 1 }
  return alerts.sort((x, y) => order[x.level] - order[y.level])
}

/** 汇总用：把一组账号的预警压成计数 */
export function countAlerts(alerts = []) {
  return {
    total: alerts.length,
    danger: alerts.filter((a) => a.level === 'danger').length,
    warn: alerts.filter((a) => a.level === 'warn').length
  }
}
