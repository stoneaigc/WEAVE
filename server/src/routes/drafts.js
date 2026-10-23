import { Router } from 'express'
import db from '../db.js'
import { parsePaging, paginate } from '../paging.js'
import { chatComplete } from '../aiConfig.js'
import { adapt, PLATFORMS } from '../adapter.js'
import { recordAutoPublish, recordPublish } from '../publishLog.js'
import { moveToTrash } from '../trash.js'
import { publish, publishInfo } from '../publishers.js'
import { renderArticle, listThemes, outlineToText } from '../layout.js'

const router = Router()

/**
 * 成稿提示词：固化《做课的方法》五段骨架，并输出结构化 Markdown。
 *
 * 为什么改成 Markdown（原来是「不要写小标题、不要分点罗列」）：
 * 那条约束是为了口语散文感，代价是发到公众号是一整面文字墙——
 * 排版器没有小标题和要点块可以渲染，只能做出字号和行距。
 * 现在让模型直接产出结构，正文纯文本由它派生（见 outlineToText），
 * 于是多平台适配、飞书归档、公众号发布这些消费纯文本的链路一行都不用改。
 *
 * 标记语法刻意限制到四种：语法越多模型越容易写错，写错的部分会原样显示给读者。
 */
function buildPrompt({ title, angle, platform }) {
  return (
    `你是公众号「三石AIGC」的作者，风格口语化，写给想用 AI 提效的普通职场人。\n\n` +
    `请以下面选题写一篇 800-1000 字的文章。\n` +
    `选题：${title}\n` +
    (angle ? `切入角度：${angle}\n` : '') +
    (platform ? `首发平台：${platform}\n` : '') +
    `\n严格按这个顺序写，不要打乱：\n` +
    `1. 场景开场：先给一个真实职场痛点场景，让人一眼认出自己\n` +
    `2. 旧答案失效：说清以前怎么做、为什么累或行不通\n` +
    `3. 新答案：给出一句话方法论，讲清现在该怎么做\n` +
    `4. 工具包：给出 3 步可以立刻上手的操作\n` +
    `5. 收尾：一句话记忆点，自然收束\n` +
    `\n排版：用 Markdown 写，但只用下面这四种标记\n` +
    `- \`## 小标题\`：每一节开头给一个，6-12 字，全文最多 4 个\n` +
    `- \`- 要点\`：第 4 节「3 步操作」必须写成 3 条要点，其余节不要滥用\n` +
    `- \`> 金句\`：最后那句记忆点用引用块，全文只用一次\n` +
    `- \`**加粗**\`：每节最多一处，标该节最关键的那一句\n` +
    `\n硬性要求：\n` +
    `- 不要输出文章标题，标题是单独字段\n` +
    `- 不要出现「首先/其次/最后」「综上所述」这类套话\n` +
    `- 不要用有序列表、表格、代码块围栏、图片语法、链接语法\n` +
    `- 不要编造具体数据、公司名、人名\n` +
    `- 直接输出正文，不要任何开头说明`
  )
}

/**
 * 把已有散文正文升级成结构化 Markdown（存量成稿用）。
 * 只加标记不改内容——否则「排版一下」会变成「重写一遍」，用户改过的地方全丢。
 */
function buildStructurePrompt({ title, body }) {
  return (
    `你是公众号排版编辑。下面是一篇已经写好的文章，只做格式加工，不写新内容。\n\n` +
    `标题：${title}\n\n原文：\n${body}\n\n` +
    `规则：\n` +
    `1. 措辞一个字都不改：不润色、不缩写、不扩写、不增删句子。\n` +
    `2. 不要把标题写进正文——标题是单独字段，正文里重复一遍是错的。\n` +
    `3. \`## 小标题\`：每个自然段群前面加一个，6-12 字，全文不超过 4 个。` +
    `小标题是你新写的概括，不算改内容。\n` +
    `4. \`- 要点\`：原文里出现「三步」「先…然后…最后」「第一…第二」这类成组步骤时，` +
    `拆成要点条目，每条沿用原文措辞，不要改写。\n` +
    `5. \`> 金句\`：把结尾那句记忆点改成引用块，并在原来的位置删掉它——` +
    `同一个句子不要既是普通段落又是引用块。\n` +
    `6. \`**加粗**\`：每节最多一处，标该节最关键的那一句。\n` +
    `7. 不要用有序列表、表格、代码块围栏、图片语法、链接语法。\n` +
    `\n直接输出加完标记的全文，不要任何说明。`
  )
}

router.get('/platforms', (req, res) => {
  // 把发布通道状态一起下发：前端据此决定「一键发布」按钮出不出
  const platforms = PLATFORMS.map((p) => ({ ...p, publish: publishInfo(p.key) }))
  res.json({ ok: true, data: { platforms } })
})

/**
 * 一键发布（桩）：路由与契约先立好，各平台实现待接入。
 * 现在统一返回 501 + 人话提示，前端展示为「通道未开通」，不当错误报红。
 */
router.post('/:id/publish/:platform', async (req, res) => {
  const id = Number(req.params.id)
  const platform = String(req.params.platform || '')
  const draft = db.prepare('SELECT id, title, body, status FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })

  const version = db
    .prepare('SELECT platform, body FROM draft_versions WHERE draft_id = ? AND platform = ?')
    .get(id, platform)
  if (!version) return res.status(400).json({ ok: false, error: '该平台还没适配，先生成适配版' })

  try {
    // image_paths 由调用方给（本地图片绝对路径）。公众号正文/贴图里的图必须是
    // 上传后拿到的永久 media_id，不能是外链，所以这里只收本地文件。
    const imagePaths = Array.isArray(req.body?.image_paths) ? req.body.image_paths : []
    const r = await publish({ platform, draft, version, images: imagePaths })
    // 写台账 + 置状态，一起做（见 publishLog.recordAutoPublish）
    const logId = recordAutoPublish({ draft, platform, result: r, images: imagePaths })
    res.json({ ok: true, data: { ...(r || {}), log_id: logId }, message: '已发布，并记入发布台账' })
  } catch (e) {
    /**
     * 失败的发布也要留痕，否则"试过一次没发出去"这件事第二天就忘了，
     * 用户只记得"我发过"，于是同一篇会重发一遍。
     * 只记通道真的被调起的情况——501（通道没开通）不算，那是没试过。
     */
    if (e.status !== 501) {
      try {
        recordPublish({
          draftId: draft.id,
          title: draft.title,
          platform,
          way: 'auto',
          status: 'failed',
          note: String(e.message || '发布失败').slice(0, 300)
        })
      } catch {
        /* 台账写不进去也不能把原始错误吞掉 */
      }
    }
    res.status(e.status || 500).json({ ok: false, error: e.message })
  }
})

/** 成稿列表：分页 + 关键词 */
router.get('/', (req, res) => {
  const { q } = req.query
  const { page, perPage, offset } = parsePaging(req.query, { perPage: 10 })

  const where = []
  const params = []
  if (q) {
    where.push('(d.title LIKE ? OR d.body LIKE ?)')
    params.push(`%${q}%`, `%${q}%`)
  }

  const { items, pagination } = paginate(db, {
    select: `d.id, d.topic_id, d.title, d.status, d.ai_generated, d.model, d.word_count,
             d.cost_ms, d.created_at, d.updated_at, d.archive_url,
             (SELECT COUNT(*) FROM draft_versions v WHERE v.draft_id = d.id) AS version_count`,
    from: 'drafts d',
    where,
    params,
    order: 'd.updated_at DESC, d.id DESC',
    page,
    perPage,
    offset
  })

  res.json({ ok: true, data: { items, pagination } })
})

router.get('/:id', (req, res) => {
  const id = Number(req.params.id)
  const draft = db.prepare('SELECT * FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })
  const versions = db
    .prepare('SELECT id, platform, body, created_at FROM draft_versions WHERE draft_id = ? ORDER BY id')
    .all(id)
  res.json({ ok: true, data: { ...draft, versions } })
})

/** 手工新建成稿（不调 AI，用于粘贴已有稿子） */
router.post('/', (req, res) => {
  const title = String(req.body?.title || '').trim()
  if (!title) return res.status(400).json({ ok: false, error: '标题不能为空' })
  const body = String(req.body?.body || '')

  const info = db
    .prepare(
      `INSERT INTO drafts (topic_id, title, body, status, ai_generated, word_count)
       VALUES (?, ?, ?, 'draft', 0, ?)`
    )
    .run(req.body?.topic_id || null, title, body, body.length)

  return res.json({ ok: true, data: { id: info.lastInsertRowid }, message: '已创建' })
})

/** 对选题做 AI 成稿 */
router.post('/generate', async (req, res) => {
  const topicId = Number(req.body?.topic_id)
  const topic = topicId
    ? db.prepare('SELECT id, title, summary, note, platform FROM topics WHERE id = ?').get(topicId)
    : null
  const title = String(req.body?.title || topic?.title || '').trim()
  if (!title) return res.status(400).json({ ok: false, error: '缺少标题' })

  const existed = topicId ? db.prepare('SELECT id FROM drafts WHERE topic_id = ?').get(topicId) : null

  try {
    const r = await chatComplete({
      kind: 'draft',
      messages: [
        {
          role: 'user',
          content: buildPrompt({
            title,
            angle: String(req.body?.angle || topic?.note || topic?.summary || ''),
            platform: topic?.platform || ''
          })
        }
      ],
      temperature: 0.75,
      maxTokens: 2400
    })

    let md = String(r.content || '').trim()
    // 万一模型还是写了开场白，把第一段客套话剥掉
    md = md.replace(/^(好的|当然|以下是|这是一篇).{0,40}?[：:]\s*/i, '').trim()
    // 模型偶尔会把整篇塞进代码块围栏里，剥掉，否则标记全变成纯文本
    md = md.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim()
    if (!md) return res.status(502).json({ ok: false, error: '模型返回空内容，请重试或更换模型' })

    /**
     * 纯文本正文由结构化正文派生，而不是反过来。
     * 多平台适配（adapter.js）与飞书归档吃的都是纯文本，让它们各自解析一遍
     * Markdown 不如在这里统一剥一次标记——剥错了只有一处要改。
     */
    const content = outlineToText(md)

    if (existed) {
      db.prepare(
        `UPDATE drafts SET title = ?, body = ?, outline_md = ?, ai_generated = 1, model = ?, cost_ms = ?,
         word_count = ?, updated_at = datetime('now','localtime') WHERE id = ?`
      ).run(title, content, md, r.model, r.costMs, content.length, existed.id)
      // 正文变了，旧平台的适配版本就失效了，重新适配时才生成
      db.prepare('DELETE FROM draft_versions WHERE draft_id = ?').run(existed.id)
      db.prepare("UPDATE topics SET status = 'drafting', updated_at = datetime('now','localtime') WHERE id = ?").run(topicId)
      return res.json({ ok: true, data: { id: existed.id, regenerated: true, costMs: r.costMs }, message: '已重新成稿' })
    }

    const info = db
      .prepare(
        `INSERT INTO drafts (topic_id, title, body, outline_md, status, ai_generated, model, cost_ms, word_count)
         VALUES (?, ?, ?, ?, 'draft', 1, ?, ?, ?)`
      )
      .run(topicId || null, title, content, md, r.model, r.costMs, content.length)

    if (topicId) {
      db.prepare("UPDATE topics SET status = 'drafting', updated_at = datetime('now','localtime') WHERE id = ?").run(topicId)
    }

    res.json({
      ok: true,
      data: { id: info.lastInsertRowid, wordCount: content.length, costMs: r.costMs, model: r.model },
      message: `成稿完成：${content.length} 字，耗时 ${(r.costMs / 1000).toFixed(1)}s`
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/* ------------------------------------------------------------------ *
 * 排版：结构化正文 → 公众号可用的内联样式 HTML
 * ------------------------------------------------------------------ */

router.get('/layout/themes', (req, res) => {
  res.json({ ok: true, data: { themes: listThemes() } })
})

/**
 * 渲染排版稿。
 *
 * 走 GET 而不是 POST：渲染是纯函数（同一份正文 + 同一皮肤必然同一结果），
 * 没有副作用，用 GET 才能被浏览器缓存、也方便直接在新标签里打开。
 */
router.get('/:id/render', (req, res) => {
  const id = Number(req.params.id)
  const draft = db.prepare('SELECT id, title, body, outline_md FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })

  const theme = String(req.query.theme || 'classic')
  const html = renderArticle({
    md: draft.outline_md,
    body: draft.body,
    title: req.query.title === '1' ? draft.title : '',
    theme,
    footer: String(req.query.footer || '')
  })

  res.json({
    ok: true,
    data: {
      html,
      theme: (listThemes().find((t) => t.key === theme) || listThemes()[0]).key,
      structured: Boolean(String(draft.outline_md || '').trim())
    }
  })
})

/** 把已有散文正文升级成结构化 Markdown；已有的话就是重新打一遍标记 */
router.post('/:id/structure', async (req, res) => {
  const id = Number(req.params.id)
  const draft = db.prepare('SELECT id, title, body FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })
  if (!String(draft.body || '').trim()) {
    return res.status(400).json({ ok: false, error: '正文为空，先写一篇再来排版' })
  }

  try {
    const r = await chatComplete({
      kind: 'draft',
      messages: [
        { role: 'user', content: buildStructurePrompt({ title: draft.title, body: draft.body }) }
      ],
      temperature: 0.3, // 排版是「改格式不是改内容」，温度高了模型会顺手润色
      maxTokens: 3000
    })

    let md = String(r.content || '').trim()
    md = md.replace(/^(好的|当然|以下是).{0,40}?[：:]\s*/i, '').trim()
    md = md.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim()
    if (!md) return res.status(502).json({ ok: false, error: '模型返回空内容，请重试' })

    db.prepare(
      `UPDATE drafts SET outline_md = ?, updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(md, id)

    res.json({
      ok: true,
      data: { outline: md, costMs: r.costMs },
      message: `已生成排版结构（${md.length} 字），去「排版」里看看`
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

/** 手改结构化正文：自动打标难免有不合意的地方，改完直接存回去 */
router.put('/:id/outline', (req, res) => {
  const id = Number(req.params.id)
  const info = db
    .prepare(
      `UPDATE drafts SET outline_md = ?, updated_at = datetime('now','localtime') WHERE id = ?`
    )
    .run(String(req.body?.outline || ''), id)
  if (!info.changes) return res.status(404).json({ ok: false, error: '成稿不存在' })
  res.json({ ok: true, message: '排版结构已保存' })
})

/**
 * 成稿调优的四种操作（FR-04）。
 * 「加数据」刻意不要求模型编数字——系统提示词里明确禁止编造数据，
 * 所以这里让模型给出数据口径与来源建议，精确值留占位符由作者核实。
 */
const REFINE_OPS = {
  shorten: {
    label: '缩短',
    target: '380-480 字',
    instruct:
      `把文章压缩到 380-480 字。\n` +
      `保留：痛点场景、一句话方法论、3 步操作、收尾记忆点。\n` +
      `砍掉：重复表述、修饰性形容、次要例子。不得新增任何新信息，不要写小标题。`
  },
  expand: {
    label: '扩写',
    target: '1200-1400 字',
    instruct:
      `把文章扩写到 1200-1400 字。\n` +
      `扩什么：把场景写具体（谁、在什么场合、卡在哪一步）、把 3 步操作每一步的动手细节写足、补一个反例（这样做为什么会翻车）。\n` +
      `不要：不要加新观点、不要写小标题、不要注水重复。`
  },
  reangle: {
    label: '换角度',
    target: '与原文相当',
    instruct:
      `换一个切入角度重写这篇文章，核心结论不变。\n` +
      `换法：把开头场景换成另一类读者的处境，或把叙述顺序改成「先给结论再讲为什么」，或把视角从「我教你」换成「我也踩过这个坑」。\n` +
      `字数与原文相当，仍不写小标题。`
  },
  adddata: {
    label: '加数据',
    target: '略长于原文',
    instruct:
      `在这篇文章需要说服力但只有断言的地方，补上数据支撑。\n` +
      `硬性要求：绝对不要编造精确数字、公司名、机构名。\n` +
      `正确做法：给出「该补什么口径的数据」和「去哪类来源可查证」，并在正文中以占位形式写出，例如：\n` +
      `「〔待补：2025 年国内该类工具的使用率，建议查 XXX 年度报告〕」。\n` +
      `其余文字尽量不变。`
  }
}

/**
 * 调优：可以对编辑器里未保存的正文直接操作（draft_id 为空时不落库）。
 * 落库时同时清掉旧适配版——正文变了，旧平台文案必须重新生成。
 */
router.post('/refine', async (req, res) => {
  const op = String(req.body?.op || '')
  const spec = REFINE_OPS[op]
  if (!spec) {
    return res.status(400).json({ ok: false, error: `不支持的操作：${op || '空'}` })
  }

  const draftId = Number(req.body?.draft_id) || null
  let title = String(req.body?.title || '').trim()
  let body = String(req.body?.body || '')

  if (draftId) {
    const d = db.prepare('SELECT id, title, body FROM drafts WHERE id = ?').get(draftId)
    if (!d) return res.status(404).json({ ok: false, error: '成稿不存在' })
    title = d.title
    if (!body.trim()) body = d.body || ''
  }
  if (!body.trim()) return res.status(400).json({ ok: false, error: '没有可调优的正文' })

  const extra = String(req.body?.extra || '').trim()

  try {
    const r = await chatComplete({
      kind: 'draft',
      messages: [
        {
          role: 'user',
          content:
            `你是公众号「三石AIGC」的作者，风格口语化。下面是一篇已写好的文章，请按要求改写。\n\n` +
            `标题：${title}\n\n原文：\n${body}\n\n` +
            `改写要求：\n${spec.instruct}\n` +
            (extra ? `补充要求：${extra}\n` : '') +
            `\n保留原有风格约束：不要写小标题，不要「首先/其次/最后」，不要分点罗列。\n` +
            `直接输出改写后的正文，不要任何说明。`
        }
      ],
      temperature: 0.8,
      maxTokens: 3000
    })

    let content = String(r.content || '').trim()
    content = content.replace(/^(好的|当然|以下是|改写后|这是).{0,40}?[：:]\s*/i, '').trim()
    if (!content) return res.status(502).json({ ok: false, error: '模型返回空内容，请重试' })

    if (draftId) {
      // 调优改的是散文正文，旧排版结构同步失效（理由同 PUT /:id）
      db.prepare(
        `UPDATE drafts SET body = ?, outline_md = NULL, word_count = ?, ai_generated = 1, model = ?, cost_ms = ?,
         updated_at = datetime('now','localtime') WHERE id = ?`
      ).run(content, content.length, r.model, r.costMs, draftId)
      db.prepare('DELETE FROM draft_versions WHERE draft_id = ?').run(draftId)
    }

    res.json({
      ok: true,
      data: {
        op,
        label: spec.label,
        target: spec.target,
        body: content,
        wordCount: content.length,
        costMs: r.costMs,
        model: r.model,
        saved: !!draftId
      },
      message: `${spec.label}完成：${content.length} 字，耗时 ${(r.costMs / 1000).toFixed(1)}s`
    })
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) })
  }
})

router.put('/:id', (req, res) => {
  const id = Number(req.params.id)
  const row = db.prepare('SELECT id FROM drafts WHERE id = ?').get(id)
  if (!row) return res.status(404).json({ ok: false, error: '成稿不存在' })

  const title = String(req.body?.title || '').trim()
  const body = String(req.body?.body || '')
  if (!title) return res.status(400).json({ ok: false, error: '标题不能为空' })

  // 排版结构是从纯文本正文派生出来的，正文一改它必然失效；
  // 留着旧结构只会让排版预览和正文对不上，所以直接清掉，让用户重新点一次。
  db.prepare(
    `UPDATE drafts SET title = ?, body = ?, outline_md = NULL, word_count = ?,
     updated_at = datetime('now','localtime')
     WHERE id = ?`
  ).run(title, body, body.length, id)
  res.json({ ok: true, data: { id }, message: '已保存（排版结构已失效，需重新生成）' })
})

router.patch('/:id/status', (req, res) => {
  const id = Number(req.params.id)
  const status = String(req.body?.status || '')
  if (!['draft', 'ready', 'published'].includes(status)) {
    return res.status(400).json({ ok: false, error: '状态不合法' })
  }
  const info = db.prepare("UPDATE drafts SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(status, id)
  if (!info.changes) return res.status(404).json({ ok: false, error: '成稿不存在' })
  res.json({ ok: true, data: { id, status }, message: '已更新' })
})

router.delete('/:id', (req, res) => {
  // 不再物理删除：整行 + 各平台适配版一起搬进回收站，可还原
  const trashId = moveToTrash('draft', Number(req.params.id))
  if (!trashId) return res.status(404).json({ ok: false, error: '成稿不存在' })
  res.json({ ok: true, data: { trash_id: trashId }, message: '已删除，可在回收站还原' })
})

/** 单平台适配：算完直接落库，前端刷新就能拿到 */
router.post('/:id/adapt', (req, res) => {
  const id = Number(req.params.id)
  const draft = db.prepare('SELECT id, title, body FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })

  const platform = String(req.body?.platform || '')
  const r = adapt({ title: draft.title, body: draft.body, platform })
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error })

  db.prepare(
    `INSERT INTO draft_versions (draft_id, platform, body)
     VALUES (?, ?, ?)
     ON CONFLICT(draft_id, platform) DO UPDATE SET body = excluded.body, created_at = datetime('now','localtime')`
  ).run(id, platform, r.body)

  res.json({ ok: true, data: r, message: `已适配${r.label}（${r.charCount} 字）` })
})

/** 一键全平台适配 */
router.post('/:id/adapt-all', (req, res) => {
  const id = Number(req.params.id)
  const draft = db.prepare('SELECT id, title, body FROM drafts WHERE id = ?').get(id)
  if (!draft) return res.status(404).json({ ok: false, error: '成稿不存在' })

  const upsert = db.prepare(
    `INSERT INTO draft_versions (draft_id, platform, body)
     VALUES (?, ?, ?)
     ON CONFLICT(draft_id, platform) DO UPDATE SET body = excluded.body, created_at = datetime('now','localtime')`
  )
  let n = 0
  for (const p of PLATFORMS) {
    const r = adapt({ title: draft.title, body: draft.body, platform: p.key })
    if (r.ok) {
      upsert.run(id, p.key, r.body)
      n++
    }
  }
  res.json({ ok: true, data: { count: n }, message: `已适配 ${n} 个平台` })
})

/** 直接改适配后的文案：自动标签/截断难免有不合意的地方，改完直接存回去 */
router.put('/:id/versions/:platform', (req, res) => {
  const info = db
    .prepare(
      `UPDATE draft_versions SET body = ?, created_at = datetime('now','localtime')
       WHERE draft_id = ? AND platform = ?`
    )
    .run(String(req.body?.body || ''), Number(req.params.id), req.params.platform)
  if (!info.changes) return res.status(404).json({ ok: false, error: '该平台版本不存在，先点适配' })
  res.json({ ok: true, message: '已保存' })
})

router.delete('/:id/versions/:platform', (req, res) => {
  const info = db
    .prepare('DELETE FROM draft_versions WHERE draft_id = ? AND platform = ?')
    .run(Number(req.params.id), req.params.platform)
  if (!info.changes) return res.status(404).json({ ok: false, error: '该平台版本不存在' })
  res.json({ ok: true, message: '已移除' })
})

export default router
