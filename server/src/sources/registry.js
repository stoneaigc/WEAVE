/**
 * 采集源注册表 —— 口径来自 probe/结论-数据源定档.md（2026-10-15 实测定档）
 * 原则：有风控的源一律不接（微博 403 / 知乎 401 已永久移除）
 *
 * 每个源只需产出 { title, heat_raw, url, summary? }，其余（归一、落库、熔断）由 collector 统一处理。
 */

import { assertPublicUrl } from '../net.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const DEFAULT_MAX_REDIRECTS = 3

/**
 * 带 SSRF 防护的 GET。
 *
 * 关键点是不用 fetch 自带的 redirect:'follow' —— 那样我们只看得见第一跳，
 * 一个 302 就能把请求从公网域名悄悄拐到 127.0.0.1，中间根本没有拦截机会。
 * 这里手动跟随，每一跳都重新校验目标地址。
 */
export async function httpGet(url, { timeout = 10000, headers = {}, maxRedirects = DEFAULT_MAX_REDIRECTS } = {}) {
  const start = Date.now()
  let current = String(url || '')

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const guard = assertPublicUrl(current)
    if (!guard.ok) {
      return { ok: false, status: 0, latencyMs: Date.now() - start, text: '', error: guard.error }
    }

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeout)
    try {
      const res = await fetch(guard.url, {
        method: 'GET',
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          ...headers
        },
        signal: ctrl.signal,
        redirect: 'manual'
      })

      // 重定向：换下一跳重新校验，不在这里读 body
      const location = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && location) {
        current = new URL(location, guard.url).toString()
        continue
      }

      const text = await res.text()
      return { ok: res.ok, status: res.status, latencyMs: Date.now() - start, text }
    } catch (e) {
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - start,
        text: '',
        error: e.name === 'AbortError' ? 'timeout' : String(e.message || e)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    ok: false,
    status: 0,
    latencyMs: Date.now() - start,
    text: '',
    error: `重定向次数超过 ${maxRedirects} 次，已放弃`
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const SOURCES = [
  {
    key: 'baidu',
    platform: '百度',
    name: '百度热搜（实时榜）',
    url: 'https://top.baidu.com/api/board?platform=wise&tab=realtime',
    note: '无原生热度值，看板显示排名序',
    // 百度只给榜位不给热度，硬换算出来的数字是假的，UI 必须按排名序显示
    heat_kind: 'rank',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.data?.cards?.[0]?.content?.[0]?.content ?? []
      return list.map((x, i) => ({
        title: x.word || x.query,
        heat_raw: x.isTop ? 10000 : Math.max(0, 1000 - (Number(x.index) || 0) * 10),
        rank: i + 1,
        url: x.url || `https://www.baidu.com/s?wd=${encodeURIComponent(x.word || '')}`
      }))
    }
  },
  {
    key: 'bilibili',
    platform: 'B站',
    name: 'B站全站排行榜',
    url: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all',
    note: '热度=播放量，量级百万',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.data?.list ?? []
      return list.map((x) => ({
        title: x.title,
        heat_raw: Number(x?.stat?.view) || 0,
        url: x.short_link_v2 || `https://www.bilibili.com/video/${x.bvid}`
      }))
    }
  },
  {
    key: 'toutiao',
    platform: '头条',
    name: '今日头条热榜',
    url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    note: '热度=HotValue，量级千万',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.data ?? []
      return list.map((x) => ({
        title: x.Title,
        heat_raw: Number(x.HotValue) || 0,
        url: x.Url
      }))
    }
  },
  {
    key: 'douyin',
    platform: '抖音',
    name: '抖音热搜榜',
    url: 'https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/',
    note: '热度=hot_value，量级千万',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.word_list ?? j?.data?.word_list ?? []
      return list.map((x) => ({
        title: x.word,
        heat_raw: Number(x.hot_value) || 0,
        url: `https://www.douyin.com/hot/${x.sentence_id || ''}`
      }))
    }
  },
  {
    key: 'thepaper',
    platform: '澎湃',
    name: '澎湃新闻热榜',
    url: 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar',
    note: '热度=点赞+互动，量级百级',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.data?.hotNews ?? []
      return list.map((x) => ({
        title: x.name,
        heat_raw: (Number(x.praiseTimes) || 0) + (Number(x.interactionNum) || 0),
        url: x.link || `https://www.thepaper.cn/newsDetail_forward_${x.contId}`
      }))
    }
  },
  {
    key: 'aihot_hot',
    platform: 'AIHOT',
    name: 'AI 热点榜',
    url: 'https://aihot.virxact.com/api/v1/hot-topics',
    note: '热度=signalCount 信号数，AI 垂直',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.items ?? []
      return list.map((x) => ({
        title: x.title,
        heat_raw: Number(x.signalCount) || Number(x.sourceCount) || 0,
        rank: Number(x.rank) || null,
        url: x?.links?.aihot || '',
        // 来源名、原始信号数这些下游要用（贴图要标注来源），但不参与热度排序，
        // 所以放进 meta 而不是各开一列 —— 换成别的源就自然为空
        meta: {
          source_name: x?.source?.name || '',
          signal_count: Number(x.signalCount) || 0,
          source_count: Number(x.sourceCount) || 0,
          participant_count: Number(x.participantCount) || 0,
          original_url: x?.links?.original || ''
        }
      }))
    }
  },
  {
    key: 'aihot_items',
    platform: 'AIHOT',
    name: 'AI 精选资讯流',
    url: 'https://aihot.virxact.com/api/v1/items?mode=selected&window=24h&limit=50',
    note: 'score 为策展分，带摘要',
    parse(res) {
      const j = safeJson(res.text)
      const list = j?.items ?? []
      return list.map((x) => ({
        title: x.title,
        heat_raw: Number(x.score) || 0,
        url: x?.links?.aihot || x?.links?.original || '',
        summary: (x.summary || '').slice(0, 200) || ''
      }))
    }
  }
]

export const getSource = (key) => SOURCES.find((s) => s.key === key)
