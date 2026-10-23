/**
 * 回收站读写接口。
 *
 * 只暴露「看 / 还原 / 彻底删 / 清空」四个动作——回收站是后悔药，
 * 不是第二个编辑区，所以不给「修改里面的内容」这种口子。
 */

import { Router } from 'express'
import { listTrash, restoreFromTrash, purgeTrash, emptyTrash, ENTITY_KEYS } from '../trash.js'

const router = Router()

router.get('/', (req, res) => {
  const r = listTrash({ entity: String(req.query.entity || ''), q: String(req.query.q || '') })
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error })
  res.json({ ok: true, data: { items: r.items, entities: ENTITY_KEYS } })
})

router.post('/restore', (req, res) => {
  const id = Number(req.body?.id)
  if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: '缺少 id' })
  const r = restoreFromTrash(id)
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error })
  res.json({ ok: true, data: r, message: `已还原${r.title ? `「${r.title}」` : ''}` })
})

/** 彻底删除：这一步之后就真没了，前端必须二次确认 */
router.delete('/:id', (req, res) => {
  const ok = purgeTrash(Number(req.params.id))
  if (!ok) return res.status(404).json({ ok: false, error: '回收站里没有这条记录' })
  res.json({ ok: true, message: '已彻底删除' })
})

router.post('/empty', (req, res) => {
  const n = emptyTrash()
  res.json({ ok: true, data: { removed: n }, message: `已清空回收站（${n} 条）` })
})

export default router
