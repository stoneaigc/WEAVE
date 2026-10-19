/**
 * 导出 Markdown（FR-06）。
 *
 * 为什么在前端做而不是走后端接口？纯本地部署，内容已经在浏览器里，
 * 再绕一趟服务端下载只是多一次往返。Blob + a[download] 一行搞定。
 *
 * 文件名带日期：导出的稿子会被拖进飞书/文件夹里归档，没有日期很快就会撞名。
 */

const safeName = (s) =>
  String(s || '未命名')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 40)

const stamp = () => new Date().toISOString().slice(0, 10)

function triggerDownload(filename, text) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // 立刻 revoke 会让部分浏览器来不及取到内容，延后一拍更稳
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 单平台版：标题 + 平台 + 正文 + 话题标签 */
export function buildVersionMarkdown({ title = '', platform = '', label = '', body = '', tags = [] }) {
  // 注意：不能用 filter(Boolean) 压空串——空串是刻意留的空行，
  // 滤掉后分隔线会直接贴住正文（「---\n正文」不是合法的分隔线写法）
  const head = [`# ${title || '未命名'}`, '', `- 平台：${label || platform}`, `- 导出时间：${stamp()}`]
  if (tags?.length) head.push(`- 话题标签：${tags.map((t) => `#${t}`).join(' ')}`)
  // 末尾两个空串：第一个是分隔线前的空行，第二个保证分隔线后也有空行
  head.push('', '---', '', '')
  return `${head.join('\n')}${body || ''}\n`
}

/** 整篇合集：正文 + 各平台适配版，一次导全，省得一个一个点 */
export function buildBundleMarkdown({ title = '', body = '', versions = [], platformMap = {} }) {
  const parts = [`# ${title || '未命名'}`, '', `- 导出时间：${stamp()}`, '', '---', '', '## 原文', '', body || '']

  for (const v of versions || []) {
    parts.push('', '---', '', `## ${platformMap[v.platform] || v.platform}`, '', v.body || '')
  }
  return parts.join('\n') + '\n'
}

export function downloadVersionMarkdown(payload) {
  triggerDownload(`${safeName(payload.title)}-${payload.label || payload.platform}-${stamp()}.md`, buildVersionMarkdown(payload))
}

export function downloadBundleMarkdown(payload) {
  triggerDownload(`${safeName(payload.title)}-全平台-${stamp()}.md`, buildBundleMarkdown(payload))
}
