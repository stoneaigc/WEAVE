/**
 * 外链收敛。
 *
 * 热点 URL 来自外部抓取，理论上可能是 javascript: / data: 这类伪协议，
 * 直接塞进 <a href> 就给了它一次在本页执行的权限。
 * 只放行 http/https，其余一律返回空串 —— 调用方判空后渲染成纯文本。
 */
export function safeUrl(raw) {
  const s = String(raw || '').trim()
  if (!/^https?:\/\//i.test(s)) return ''
  // 协议判断后再交给 URL 解析一次，挡掉 "https://" 后面夹奇怪字符的畸形写法
  try {
    new URL(s)
  } catch {
    return ''
  }
  return s
}
