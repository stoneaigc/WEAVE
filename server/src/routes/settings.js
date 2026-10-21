import { Router } from 'express'
import { getPublic, save, PRESETS, chatComplete, listModels, modelWarning } from '../aiConfig.js'
import {
  getPublic as getPublishPublic,
  save as savePublish
} from '../publishConfig.js'
import { publishInfo, testWechatConnection } from '../publishers.js'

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

/* ---------------------------------------------------------------- *
 * 发布通道凭据（目前只有公众号需要）
 *
 * 与 AI 配置刻意保持同一套约定：密文只回显掩码、留空不改、含 **** 不改、
 * 存文件不存库（备份用 VACUUM INTO 复制整库，凭据进库就会跟着备份到处跑）。
 * ---------------------------------------------------------------- */

router.get('/publish', (req, res) => {
  res.json({ ok: true, data: { ...getPublishPublic(), channels: publishInfo('wechat') } })
})

router.post('/publish', (req, res) => {
  try {
    const data = savePublish(req.body || {})
    res.json({
      ok: true,
      data,
      message: data.configured ? '已保存，立即生效，无需重启' : '已保存（凭据不完整，发布通道仍关闭）'
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

// 测试连接：能换到 access_token 就算通。不建草稿、不发文章
router.post('/publish/test', async (req, res) => {
  // 试之前先把参数落盘，否则测的是旧凭据
  const incoming = req.body || {}
  if (incoming.wechat_app_id || incoming.wechat_app_secret) savePublish(incoming)
  try {
    await testWechatConnection()
    res.json({ ok: true, data: { success: true } })
  } catch (e) {
    res.json({ ok: true, data: { success: false, error: String(e.message || e) } })
  }
})

export default router
