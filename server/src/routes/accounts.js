import { Router } from 'express'
import db from '../db.js'
import { parsePaging, paginate } from '../paging.js'
import { chatComplete } from '../aiConfig.js'
import { detectAlerts, countAlerts } from '../alerts.js'

const router = Router()

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

/**
 * 空值一律存 NULL。
 *
 * 直接 Number(v) 会把 '' 和 null 都算成 0，
 * 于是界面上的 0 分不清是「这期真的挂零」还是「这一项压根没录」——
 * 健康分拿它当分母会算出满屏的怪数据。
 */
const numOrNull = (v) => {
  if (v === '' || v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
const std = (a) => {
  if (a.length < 2) return 0
  const m = mean(a)
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)))
}

/**
 * 健康分：只跟自己比，不跟别人比。
 *
 * 为什么不搞「同领域 TOP20%」？没有可靠数据源，也踩合规。
 * 为什么不看绝对值？抖音播放和公众号阅读差一个数量级，绝对值打分是在骗自己。
 *
 * 三个维度都拿「本期 ÷ 近 4 期均值」归一化，再用历史波动（CV）扣稳定分。
 */
export function calcHealth(rows) {
  if (!rows || rows.length < 2) {
    return { score: null, level: 'unknown', reason: '至少需要 2 期数据才能打分' }
  }

  const cur = rows[rows.length - 1]
  const history = rows.slice(0, -1)
  const recent = history.slice(-4)

  const baseVal = mean(recent.map((r) => r.value || 0))
  const baseInt = mean(recent.map((r) => r.interactions || 0))
  const baseFans = mean(recent.map((r) => r.fans_total || 0))

  // 分母为 0 时不算崩，退化成「与自身持平」
  const ratio = baseVal > 0 ? (cur.value || 0) / baseVal : 1
  const intRatio = baseInt > 0 ? (cur.interactions || 0) / baseInt : 1
  // 粉丝是累计量，看增量而非总量：总量永远在涨，比总量没有意义
  const curFansGain = cur.fans_total - (history[history.length - 1]?.fans_total || 0)
  const baseFansGain = mean(
    recent.map((r, i) => r.fans_total - (recent[i - 1]?.fans_total ?? history[history.length - 2]?.fans_total ?? r.fans_total))
  )
  const fansRatio = baseFansGain !== 0 ? curFansGain / baseFansGain : 1

  const T = 50 * clamp(ratio, 0, 2)
  const I = 50 * clamp(Number.isFinite(intRatio) ? intRatio : 1, 0, 2)
  const F = 50 * clamp(Number.isFinite(fansRatio) ? fansRatio : 1, 0, 2)

  const cv = baseVal > 0 ? std(history.map((r) => r.value || 0)) / baseVal : 0
  const raw = 0.5 * T + 0.3 * I + 0.2 * F
  const score = Math.round(clamp(raw * (1 - 0.3 * clamp(cv, 0, 1)), 0, 100))

  return {
    score,
    level: score >= 70 ? 'healthy' : score >= 40 ? 'warning' : 'danger',
    parts: {
      trend: { score: Math.round(T), ratio: Number(ratio.toFixed(3)), label: '主指标' },
      interaction: { score: Math.round(I), ratio: Number((Number.isFinite(intRatio) ? intRatio : 1).toFixed(3)), label: '互动' },
      fans: { score: Math.round(F), ratio: Number((Number.isFinite(fansRatio) ? fansRatio : 1).toFixed(3)), label: '涨粉' }
    },
    stability: { cv: Number(cv.toFixed(3)), penalty: Math.round(raw - score) }
  }
}

/** 历史对比：跟自己的峰值与近期均值比，而不是跟别人的 TOP20% 比 */
export function historyCompare(rows) {
  if (!rows || rows.length < 2) return null
  const cur = rows[rows.length - 1]
  const history = rows.slice(0, -1)

  const best8 = history.slice(-8).reduce((a, b) => ((a?.value || 0) >= (b?.value || 0) ? a : b), history[history.length - 1])
  const avg4 = mean(history.slice(-4).map((r) => r.value || 0))

  return {
    current: cur.value || 0,
    vsBest: {
      value: best8?.value || 0,
      period_start: best8?.period_start || '',
      ratio: best8?.value ? (cur.value || 0) / best8.value : 1
    },
    vsAvg4: { value: Math.round(avg4), ratio: avg4 ? (cur.value || 0) / avg4 : 1 }
  }
}

function metricsOf(accountId) {
  return db
    .prepare(
      `SELECT id, period, period_start, period_end, primary_metric, value, interactions, fans_total, posts, source
       FROM metrics WHERE account_id = ? ORDER BY period_start ASC, id ASC`
    )
    .all(accountId)
}

router.get('/', (req, res) => {
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 10 })
  const { items, pagination } = paginate(db, {
    select: 'id, platform, name, status, flag, flag_note, created_at',
    from: 'accounts',
    order: 'id ASC',
    page,
    perPage,
    offset
  })

  const data = items.map((a) => {
    const rows = metricsOf(a.id)
    const h = calcHealth(rows)
    const last = rows[rows.length - 1]
    const alerts = a.status === 'active' ? detectAlerts(rows, a) : []
    return {
      ...a,
      metricCount: rows.length,
      health: h,
      alerts,
      alertCount: countAlerts(alerts),
      latest: last
        ? {
            period_start: last.period_start,
            primary_metric: last.primary_metric,
            value: last.value,
            interactions: last.interactions,
            fans_total: last.fans_total,
            posts: last.posts
          }
        : null
    }
  })

  res.json({ ok: true, data: { items: data, pagination } })
})

router.post('/', (req, res) => {
  const platform = String(req.body?.platform || '').trim()
  const name = String(req.body?.name || '').trim()
  if (!platform || !name) return res.status(400).json({ ok: false, error: '平台与账号名都要填' })

  const info = db.prepare('INSERT INTO accounts (platform, name) VALUES (?, ?)').run(platform, name)
  res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已添加账号' })
})

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id)
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(id)) {
    return res.status(404).json({ ok: false, error: '账号不存在' })
  }
  const tx = db.transaction((acc) => {
    const diags = db.prepare('SELECT id FROM diagnoses WHERE account_id = ?').all(acc)
    diags.forEach((d) => db.prepare('DELETE FROM diagnosis_items WHERE diagnosis_id = ?').run(d.id))
    db.prepare('DELETE FROM diagnoses WHERE account_id = ?').run(acc)
    db.prepare('DELETE FROM metrics WHERE account_id = ?').run(acc)
    db.prepare('DELETE FROM accounts WHERE id = ?').run(acc)
  })
  tx(id)
  res.json({ ok: true, message: '已删除账号及其数据' })
})

/**
 * 手动标记限流 / 违规（FR-14 规则 4）。
 * 这条规则没法自动判定 —— 平台不会给接口，只能靠人看到通知后录进来。
 * flag: 'limited' | 'violation' | null（传 null 取消）
 */
router.patch('/:id/flag', (req, res) => {
  const id = Number(req.params.id)
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(id)) {
    return res.status(404).json({ ok: false, error: '账号不存在' })
  }
  const raw = req.body?.flag
  const flag = ['limited', 'violation'].includes(raw) ? raw : null
  const note = flag ? String(req.body?.flag_note || '').trim() : ''
  db.prepare('UPDATE accounts SET flag = ?, flag_note = ? WHERE id = ?').run(flag, note, id)
  res.json({ ok: true, message: flag ? '已标记，预警已生效' : '已取消标记' })
})

router.get('/:id', (req, res) => {
  const id = Number(req.params.id)
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id)
  if (!account) return res.status(404).json({ ok: false, error: '账号不存在' })

  const rows = metricsOf(id)
  const diagnoses = db
    .prepare('SELECT id, model, created_at FROM diagnoses WHERE account_id = ? ORDER BY id DESC LIMIT 10')
    .all(id)

  const items = db
    .prepare(
      `SELECT i.id, i.diagnosis_id, i.priority, i.problem, i.basis, i.action, i.adopted, i.to_topic_id, d.created_at
       FROM diagnosis_items i JOIN diagnoses d ON d.id = i.diagnosis_id
       WHERE d.account_id = ? ORDER BY i.id DESC LIMIT 50`
    )
    .all(id)

  res.json({
    ok: true,
    data: {
      account,
      metrics: rows,
      health: calcHealth(rows),
      compare: historyCompare(rows),
      alerts: detectAlerts(rows, account),
      latest: rows[rows.length - 1] || null,
      diagnoses,
      diagnosisItems: items
    }
  })
})

/**
 * 录入本期指标：只录 4 个字段（主指标 / 互动合计 / 粉丝总数 / 发文数）。
 * 早期设计要录 8 个，实测太多，录入成本高到根本坚持不下去。
 */
router.post('/:id/metrics', (req, res) => {
  const accountId = Number(req.params.id)
  if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(accountId)) {
    return res.status(404).json({ ok: false, error: '账号不存在' })
  }

  const period = ['week', 'month'].includes(req.body?.period) ? req.body.period : 'week'
  const start = String(req.body?.period_start || '').trim()
  if (!start) return res.status(400).json({ ok: false, error: '缺少周期起始日期' })

  const record = {
    account_id: accountId,
    period,
    period_start: start,
    period_end: String(req.body?.period_end || '').trim() || null,
    primary_metric: String(req.body?.primary_metric || '').trim() || null,
    value: numOrNull(req.body?.value),
    interactions: numOrNull(req.body?.interactions),
    fans_total: numOrNull(req.body?.fans_total),
    posts: numOrNull(req.body?.posts)
  }

  db.prepare(
    `INSERT INTO metrics (account_id, period, period_start, period_end, primary_metric, value, interactions, fans_total, posts, source)
     VALUES (@account_id, @period, @period_start, @period_end, @primary_metric, @value, @interactions, @fans_total, @posts, 'manual')
     ON CONFLICT(account_id, period, period_start) DO UPDATE SET
       period_end = excluded.period_end,
       primary_metric = excluded.primary_metric,
       value = excluded.value,
       interactions = excluded.interactions,
       fans_total = excluded.fans_total,
       posts = excluded.posts`
  ).run(record)

  res.json({ ok: true, message: '已保存本期指标' })
})

router.delete('/:id/metrics/:metricId', (req, res) => {
  const info = db
    .prepare('DELETE FROM metrics WHERE id = ? AND account_id = ?')
    .run(Number(req.params.metricId), Number(req.params.id))
  if (!info.changes) return res.status(404).json({ ok: false, error: '记录不存在' })
  res.json({ ok: true, message: '已删除' })
})

/**
 * AI 诊断：把账号最近若干期的指标喂给模型，要它给结构化 JSON。
 * 结构化是刚需——只有拿到数组才能逐条「转为选题」。
 */
router.post('/:id/diagnose', async (req, res) => {
  const accountId = Number(req.params.id)
  const account = db.prepare('SELECT id, platform, name FROM accounts WHERE id = ?').get(accountId)
  if (!account) return res.status(404).json({ ok: false, error: '账号不存在' })

  const rows = metricsOf(accountId)
  if (rows.length < 2) {
    return res.status(400).json({ ok: false, error: '至少需要 2 期数据才能诊断，先录入指标' })
  }

  const cur = rows[rows.length - 1]
  const prev = rows[rows.length - 2]
  const cmp = historyCompare(rows)

  const brief = [
    `账号：${account.platform} / ${account.name}`,
    `主指标名：${cur.primary_metric || '（未命名）'}`,
    '',
    `本期（${cur.period_start}）：主指标 ${cur.value}，互动 ${cur.interactions}，粉丝 ${cur.fans_total}，发文 ${cur.posts}`,
    `上期（${prev.period_start}）：主指标 ${prev.value}，互动 ${prev.interactions}，粉丝 ${prev.fans_total}，发文 ${prev.posts}`,
    `近 4 期均值：主指标 ${Math.round(mean(rows.slice(-5, -1).map((r) => r.value || 0)))}`,
    cmp ? `历史 8 期最好：${cmp.vsBest.value}（${cmp.vsBest.period_start}）` : '',
    '',
    `环比：主指标 ${(((cur.value || 0) - (prev.value || 0)) / (prev.value || 1) * 100).toFixed(1)}%，` +
      `互动 ${(((cur.interactions || 0) - (prev.interactions || 0)) / (prev.interactions || 1) * 100).toFixed(1)}%，` +
      `发文 ${cur.posts} vs ${prev.posts}`
  ]
    .filter(Boolean)
    .join('\n')

  const prompt =
    `你是自媒体数据分析师，服务一个 AI 科技类公众号。\n\n${brief}\n\n` +
    `请给出诊断。要求：\n` +
    `1. 找出 3 条最值得处理的问题，按优先级排序\n` +
    `2. 每条必须给出判断依据（用上面数据说话），不要空泛\n` +
    `3. 每条给出一条可执行的下一步动作\n` +
    `4. 不要建议「多互动」「多发内容」这类废话\n\n` +
    `严格只输出 JSON，不要任何额外文字、不要 markdown 代码块：\n` +
    `{"summary":"整体判断，40字内","items":[{"priority":"high|medium|low","problem":"问题，25字内","basis":"依据，40字内","action":"动作，40字内"}]}`

  try {
    const r = await chatComplete({
      kind: 'diagnose',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
      maxTokens: 1200
    })

    const raw = String(r.content || '').trim()
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    let parsed
    try {
      parsed = JSON.parse(cleaned)
    } catch {
      return res.status(502).json({
        ok: false,
        error: '模型返回的不是合法 JSON，请重试。若反复失败，换一个结构化能力更强的模型',
        raw: raw.slice(0, 200)
      })
    }

    const diagId = db
      .prepare('INSERT INTO diagnoses (account_id, model) VALUES (?, ?)')
      .run(accountId, r.model || '').lastInsertRowid

    const insert = db.prepare(
      'INSERT INTO diagnosis_items (diagnosis_id, priority, problem, basis, action) VALUES (?, ?, ?, ?, ?)'
    )
    for (const it of (parsed.items || []).slice(0, 5)) {
      insert.run(
        diagId,
        ['high', 'medium', 'low'].includes(it.priority) ? it.priority : 'medium',
        String(it.problem || '').trim(),
        String(it.basis || '').trim(),
        String(it.action || '').trim()
      )
    }

    res.json({
      ok: true,
      data: { diagnosisId: diagId, summary: String(parsed.summary || '').trim(), costMs: r.costMs },
      message: `诊断完成，耗时 ${(r.costMs / 1000).toFixed(1)}s`
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/** 一键把诊断建议转成选题 —— 双引擎在这里闭合 */
router.post('/diagnosis-items/:itemId/to-topic', (req, res) => {
  const itemId = Number(req.params.itemId)
  const item = db.prepare('SELECT id, problem, action, to_topic_id FROM diagnosis_items WHERE id = ?').get(itemId)
  if (!item) return res.status(404).json({ ok: false, error: '建议不存在' })
  if (item.to_topic_id) {
    return res.json({ ok: true, data: { id: item.to_topic_id, duplicated: true }, message: '该建议已转过选题' })
  }

  const info = db
    .prepare(
      `INSERT INTO topics (title, summary, status, from_monitor) VALUES (?, ?, 'pending', 1)`
    )
    .run(item.problem || item.action || '诊断建议', item.action || null)

  db.prepare('UPDATE diagnosis_items SET to_topic_id = ?, adopted = 1 WHERE id = ?').run(info.lastInsertRowid, itemId)
  res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已转为选题' })
})

router.patch('/diagnosis-items/:itemId/adopt', (req, res) => {
  const adopted = req.body?.adopted ? 1 : 0
  const info = db
    .prepare('UPDATE diagnosis_items SET adopted = ? WHERE id = ?')
    .run(adopted, Number(req.params.itemId))
  if (!info.changes) return res.status(404).json({ ok: false, error: '建议不存在' })
  res.json({ ok: true, message: adopted ? '已标记采纳' : '已取消采纳' })
})

export default router
