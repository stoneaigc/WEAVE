/**
 * SSRF 防护。
 *
 * 为什么需要这一层：自定义数据源（FR-07）允许用户填任意 URL，
 * 而请求是**从服务端发出**的。不设防就等于把本机当成一个代理，
 * 让人探你这台机器上还开着什么端口、访问路由器管理页，
 * 甚至去读 169.254.169.254 —— 云服务器上那通常就是临时凭证。
 * 内置源全在公网，加这一层对它们没有副作用。
 */

import net from 'node:net'
import dns from 'node:dns/promises'

/** 一眼就该拦下的本机/内网域名。不做 DNS 也能挡掉最常见的几种写法 */
const BLOCKED_HOST_SUFFIX = ['.localhost', '.local', '.internal', '.lan', '.home.arpa']

function inRange(num, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return (num & mask) === (base & mask)
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0)
}

/** IPv4 私有/保留段判定。169.254/16 单独列出：云厂商的元数据服务就在这一段 */
function isPrivateIPv4(ip) {
  const n = ipv4ToInt(ip)
  return (
    inRange(n, ipv4ToInt('0.0.0.0'), 8) ||
    inRange(n, ipv4ToInt('10.0.0.0'), 8) ||
    inRange(n, ipv4ToInt('100.64.0.0'), 10) ||
    inRange(n, ipv4ToInt('127.0.0.0'), 8) ||
    inRange(n, ipv4ToInt('169.254.0.0'), 16) ||
    inRange(n, ipv4ToInt('172.16.0.0'), 12) ||
    inRange(n, ipv4ToInt('192.0.0.0'), 24) ||
    inRange(n, ipv4ToInt('192.0.2.0'), 24) ||
    inRange(n, ipv4ToInt('192.168.0.0'), 16) ||
    inRange(n, ipv4ToInt('198.18.0.0'), 15) ||
    inRange(n, ipv4ToInt('198.51.100.0'), 24) ||
    inRange(n, ipv4ToInt('203.0.113.0'), 24) ||
    inRange(n, ipv4ToInt('224.0.0.0'), 4) ||
    inRange(n, ipv4ToInt('240.0.0.0'), 4)
  )
}

/** IPv6 判定。::ffff: 与 64:ff9b:: 是内嵌 IPv4 的映射段，要把里面的 v4 拆出来再判一次 */
function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase()
  if (lower === '::' || lower === '::1') return true
  if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(lower)) return true // fe80::/10 link local
  if (/^ff[0-9a-f]{2}:/.test(lower)) return true // 组播

  const mapped = lower.match(/^(?:::ffff:|64:ff9b::)([0-9a-f.]+)$/i)
  if (mapped && net.isIPv4(mapped[1])) return isPrivateIPv4(mapped[1])
  // ::ffff:a.b.c.d 还有全写形式 ::ffff:0a0a:0a0a
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16)
    const lo = parseInt(hexMapped[2], 16)
    return isPrivateIPv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
  }
  return false
}

function isPrivateIp(ip) {
  return net.isIPv4(ip) ? isPrivateIPv4(ip) : net.isIPv6(ip) ? isPrivateIPv6(ip) : false
}

function isBlockedName(hostname) {
  const h = hostname.toLowerCase()
  return (
    h === 'localhost' ||
    h === 'metadata' ||
    h === 'metadata.google.internal' ||
    BLOCKED_HOST_SUFFIX.some((s) => h.endsWith(s))
  )
}

/**
 * 静态校验：协议是否合法、host 是否是内网地址。
 * 纯字符串运算，零 IO，可以放在每次请求（含每一个重定向跳）之前。
 *
 * @returns {{ok:boolean, url?:string, hostname?:string, error?:string}}
 */
export function assertPublicUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return { ok: false, error: '接口地址不能为空' }

  let u
  try {
    u = new URL(s)
  } catch {
    return { ok: false, error: '接口地址不是合法的 URL' }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: `不支持的协议 ${u.protocol}，只接受 http/https` }
  }
  // URL 里夹带凭据往往意味着有人在试探，顺手挡掉
  if (u.username || u.password) {
    return { ok: false, error: '接口地址不允许携带用户名或密码' }
  }

  // IPv6 在 URL hostname 里带方括号，去掉后再判断
  const hostname = u.hostname.replace(/^\[|\]$/g, '')
  if (!hostname) return { ok: false, error: '接口地址缺少主机名' }
  if (isBlockedName(hostname)) {
    return { ok: false, error: `不允许访问本机/内网地址（${hostname}）` }
  }
  if (isPrivateIp(hostname)) {
    return { ok: false, error: `不允许访问内网 IP（${hostname}）` }
  }

  return { ok: true, url: u.toString(), hostname }
}

/**
 * 深度校验：把域名解析一遍，确认 A/AAAA 记录也没指向内网。
 *
 * 静态检查挡不住「example.com 的 A 记录是 127.0.0.1」这种情况，只有真解析才知道。
 * 因为要发 DNS 请求，所以只在**用户新增或修改数据源时**调用，
 * 不放进每轮采集的采集路径。
 */
export async function assertHostResolvesPublic(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '')
  if (!host) return { ok: false, error: '缺少主机名' }
  if (net.isIP(host)) return isPrivateIp(host) ? { ok: false, error: `不允许访问内网 IP（${host}）` } : { ok: true }
  if (isBlockedName(host)) return { ok: false, error: `不允许访问本机/内网地址（${host}）` }

  let records
  try {
    records = await dns.lookup(host, { all: true })
  } catch {
    return { ok: false, error: `域名解析失败：${host}` }
  }
  for (const r of records) {
    if (isPrivateIp(r.address)) {
      return { ok: false, error: `域名 ${host} 解析到内网地址（${r.address}），已拒绝` }
    }
  }
  return { ok: true }
}
