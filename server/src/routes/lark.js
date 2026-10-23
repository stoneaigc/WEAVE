/**
 * 飞书知识库归档接口。
 *
 * 归档刻意不做成定时任务类型：织流一向的承诺是「数据默认不出本机」，
 * 而归档会把成稿正文送上飞书云端。所以它是**默认关闭、人手点一次才发生**
 * 的动作，不进调度器。真要自动，等用顺了再单独加，那时候用户是带着
 * "我知道它每天会往外发"这个前提去开的。
 */

import { Router } from 'express'
import db from '../db.js'
import { getPublic as getLarkPublic, save as saveLark } from '../larkConfig.js'
import { archive, testConnection } from '../larkWiki.js'
import { PLATFORMS } from '../adapter.js'

const router = Router()

router.get('/config', (req, res) => {
  res.json({ ok: true, data: getLarkPublic() })
})

router.post('/config', (req, res) => {
  res.json({ ok: true, data: saveLark(req.body || {}), message: '已保存，不用重启' })
})

router.post('/test', async (req, res) => {
  // 先落盘再测：否则测的是旧凭据，改成对的也报失败
  if (req.body && Object.keys(req.body).length) saveLark(req.body)
  res.json({ ok: true, data: await testConnection() })
})

router.post('/archive', async (req, res) => {
  const id = Number(req.body?.draft_id)
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: '缺少 draft_id' })

  const draft = db.prepare('SELECT id, title, body, archive_url FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })

  /**
   * 已归档的默认拒绝再归一次。
   * 否则同一个按钮点两下就在知识库里长出两篇同名文档——那地方没有回收站
   * （我们的回收站只管本地库），清理起来比现在麻烦得多。
   * 想重新归必须先明确要求覆盖（force）。
   */
  if (draft.archive_url && req.body?.force !== true) {
    return res.status(409).json({
      ok: false,
      error: '这篇已经归档过了',
      data: { archive_url: draft.archive_url }
    })
  }

  try {
    const r = await archive({ title: draft.title, body: draft.body, platformLabel: '' })
    db.prepare(
      "UPDATE drafts SET archive_url = ?, archived_at = datetime('now','localtime'), updated_at = datetime('now','localtime') WHERE id = ?"
    ).run(r.url, id)
    res.json({ ok: true, data: { ...r, draft_id: id }, message: '已归档到飞书' })
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message })
  }
})

/** 归档某个平台适配版：正文用适配版而不是原稿，归档才有意义 */
router.post('/archive/:id/version/:platform', async (req, res) => {
  const id = Number(req.params.id)
  const platform = String(req.params.platform || '')
  const p = PLATFORMS.find((x) => x.key === platform)
  if (!p) return res.status(400).json({ ok: false, error: `未登记的平台：${platform}` })

  const draft = db.prepare('SELECT id, title, body FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })
  const version = db
    .prepare('SELECT body FROM draft_versions WHERE draft_id = ? AND platform = ?')
    .get(id, platform)
  if (!version) return res.status(400).json({ ok: false, error: `还没有${p.label}适配版` })

  try {
    const r = await archive({ title: draft.title, body: version.body, platformLabel: p.label })
    db.prepare(
      "UPDATE drafts SET archive_url = ?, archived_at = datetime('now','localtime'), updated_at = datetime('now','localtime') WHERE id = ?"
    ).run(r.url, id)
    res.json({ ok: true, data: { ...r, draft_id: id }, message: `已归档${p.label}版到飞书` })
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message })
  }
})

export default router
