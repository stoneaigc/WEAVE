/**
 * 导出 Markdown（FR-06）。
 *
 * 为什么在前端做而不是走后端接口？纯本地部署，内容已经在浏览器里，
 * 再绕一趟服务端下载只是多一次往返。Blob + a[download] 一行搞定。
 *
 * 文件名带日期：导出的稿子会被拖进飞书/文件夹里归档，没有日期很快就会撞名。
 */

const safeName = (s) => {
  // 标题里如果全是非法字符（比如一整串符号），清洗完会是空串，文件名退化成 "-日期.md"
  const cleaned = String(s || '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[.]+$/, '') // Windows 不允许文件名以点结尾
    .slice(0, 40)
  // CON / PRN / AUX / NUL 等在 Windows 下是保留设备名，直接当文件名会被系统吞掉
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) || !cleaned ? '未命名' : cleaned
}

/**
 * 本地日期 YYYY-MM-DD。
 * 不能用 toISOString()：那是 UTC，东八区在早上 8 点前算出来会是前一天，
 * 导出的稿子归档时会落在昨天的日期里。
 */
const stamp = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function triggerDownload(filename, text) {
  // Windows 记事本靠 BOM 识别 UTF-8，不带头的话导出的中文会显示乱码
  const blob = new Blob(['\ufeff', text], { type: 'text/markdown;charset=utf-8' })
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
