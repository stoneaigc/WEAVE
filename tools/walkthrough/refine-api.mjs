/**
 * 调优接口实测（真实调模型，不落库版本 + 落库版本各一次）
 * 用法：node refine-api.mjs
 */
const BASE = process.env.BASE || 'http://localhost:8787/api'

const j = async (url, opts) => {
  const r = await fetch(url, opts)
  return r.json()
}

const draft = (await j(`${BASE}/drafts?perPage=1`)).data.items[0]
if (!draft) {
  console.log('没有成稿可测，先去工作台生成一篇')
  process.exit(0)
}
const full = (await j(`${BASE}/drafts/${draft.id}`)).data
console.log(`用成稿 #${full.id}《${full.title}》原文 ${full.body.length} 字\n`)

// 1) 不落库：只验证改写效果，不动用户数据
for (const op of ['shorten', 'adddata']) {
  const t = Date.now()
  const r = await j(`${BASE}/drafts/refine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: full.title, body: full.body, op })
  })
  if (!r.ok) {
    console.log(`[${op}] 失败：${r.error}`)
    continue
  }
  const d = r.data
  console.log(`[${op}] ${r.message}`)
  console.log(`   字数 ${full.body.length} -> ${d.wordCount}，落库=${d.saved}，耗时 ${((Date.now() - t) / 1000).toFixed(1)}s`)
  console.log(`   开头：${d.body.slice(0, 50).replace(/\n/g, ' ')}…`)
  if (op === 'adddata') {
    const holders = d.body.match(/〔[^〕]*〕|\[[^\]]*待补[^\]]*\]/g) || []
    console.log(`   数据占位符 ${holders.length} 处：${holders.slice(0, 2).join(' / ') || '（无，可能没插入占位符）'}`)
  }
  console.log('')
}

// 2) 落库版：用一次性草稿，测完删掉，不碰用户数据
const tmpTitle = '调优自测草稿（可删）'
const created = await j(`${BASE}/drafts`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ title: tmpTitle, body: full.body.slice(0, 600) })
})
const tmpId = created.data.id
const r2 = await j(`${BASE}/drafts/refine`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ draft_id: tmpId, op: 'expand' })
})
console.log(`[expand·落库] ${r2.message || r2.error}`)
console.log(`   saved=${r2.data?.saved} 字数=${r2.data?.wordCount}`)

const after = (await j(`${BASE}/drafts/${tmpId}`)).data
console.log(`   库里正文已更新：${after.body.length} 字，与返回一致=${after.body.length === r2.data?.wordCount}`)

await fetch(`${BASE}/drafts/${tmpId}`, { method: 'DELETE' })
console.log('   测试草稿已删除')
