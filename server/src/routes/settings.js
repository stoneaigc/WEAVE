import { Router } from 'express'
import { getPublic, save, PRESETS, chatComplete, listModels, modelWarning } from '../aiConfig.js'

const router = Router()

router.get('/ai', (req, res) => {
  res.json({ ok: true, data: { ...getPublic(), presets: PRESETS } })
})

router.post('/ai', (req, res) => {
  try {
    const data = save(req.body || {})
    res.json({ ok: true, data, message: '已保存' })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

// 拉取服务端可用模型清单（?force=1 强制刷新）
router.get('/ai/models', async (req, res) => {
  try {
    const models = await listModels({ force: req.query.force === '1' })
    const notes = {}
    for (const m of models) {
      const w = modelWarning(m)
      if (w) notes[m] = w
    }
    res.json({ ok: true, data: { models, notes } })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

router.post('/ai/test', async (req, res) => {
  const incoming = req.body || {}
  // 只有「地址/Key 变更」才落盘；单纯试模型（带 model 字段）不写盘
  if (!incoming.model && (incoming.base_url || incoming.api_key || incoming.model_draft)) {
    save(incoming)
  }
  try {
    const r = await chatComplete({
      kind: 'draft',
      model: incoming.model || '',
      messages: [{ role: 'user', content: '回复两个字：正常' }],
      maxTokens: 16
    })
    res.json({
      ok: true,
      data: { success: true, model: r.model, costMs: r.costMs, reply: r.content.slice(0, 50) }
    })
  } catch (e) {
    res.json({ ok: true, data: { success: false, error: String(e.message || e) } })
  }
})

export default router
