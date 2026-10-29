/**
 * 公众号数据取数（datacube）。
 *
 * 为什么要单独这一个平台：调研下来四个平台里只有公众号有官方取数接口 ——
 * 抖音要实名+应用审核（个人自媒体过审率低），小红书开放平台只面向商家电商，
 * B站没有创作者数据 API。所以「能真正自动跑」的只有这里。
 *
 * 但门槛跟发布通道是同一个：
 *   个人主体订阅号 —— 数据接口一个都调不了
 *   未认证号      —— 同样调不了
 *   已认证订阅号/服务号 —— getusersummary / getarticlesummary 全通
 * 也就是说这段代码能不能用，取决于号认没认证、IP 白名单加没加，不取决于代码。
 * 所以它沿用 FR-06b 的口径：**没配凭据时不显示入口；配了但通不过就报具体阻塞原因**，
 * 而不是笼统一句「取数失败」。最常见的失败原因是账号资质，不是代码。
 *
 * 另一条例行的诚实：拉回来的数**不会自动写库**，跟粘贴识别一样要人工核一眼再保存。
 * 拉回来的数也得人工核一眼。**自动落库听起来很省事**，但健康分是拿历史跟自己比的，
 * 一个自动写错的值会把后面几期的基线全带歪，而且没人会去发现。
 */

import { getWechatToken, wechatFetch, wechatJson, WECHAT_API } from './publishers.js'
import { getSecret } from './publishConfig.js'

/** 官方要求 begin_date 与 end_date 跨度 ≤ 7 天，超了必须分段查 */
const MAX_SPAN_DAYS = 7

/**
 * 微信的 errcode 藏在 200 响应里，不翻译的话用户看到「48001」只会以为是 bug。
 * 这几个是这条链路上真正会撞到的。
 */
const ERR_TEXT = {
  40164: '调用 IP 不在白名单里 —— 去公众号后台「开发 → 基本配置 → IP白名单」把这台机器的公网 IP 加上',
  48001: '接口未授权 —— 数据统计接口只对**已认证**的公众号开放，个人号/未认证号调不了',
  48006: '接口已被禁用，去开放平台确认该能力是否还开着',
  45009: '今日接口调用次数已达上限，明天再试或改手动录入',
  61500: '日期格式不对（应为 YYYY-MM-DD）',
  40013: 'AppID 无效，去设置页核对一下',
  40001: 'AppSecret 无效或 access_token 已过期，去设置页重填'
}

function explain(code, errmsg) {
  return ERR_TEXT[Number(code)] ? `${ERR_TEXT[Number(code)]}（${code}）` : `${errmsg || '未知错误'}（${code}）`
}

const pad = (n) => String(n).padStart(2, '0')
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 7 天一段切开，逐段请求后再自行汇总 */
function splitSpan(start, end) {
  const spans = []
  let cur = new Date(start + 'T00:00:00')
  const stop = new Date(end + 'T00:00:00')
  while (cur <= stop) {
    const pieceEnd = new Date(cur)
    pieceEnd.setDate(pieceEnd.getDate() + MAX_SPAN_DAYS - 1)
    const realEnd = pieceEnd > stop ? new Date(stop) : pieceEnd
    spans.push([fmt(cur), fmt(realEnd)])
    cur = new Date(realEnd)
    cur.setDate(cur.getDate() + 1)
  }
  return spans
}

async function datacube(endpoint, token, begin, finish) {
  const res = await wechatFetch(`${WECHAT_API}/datacube/${endpoint}?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ begin_date: begin, end_date: finish })
  })
  const r = await wechatJson(res)
  if (r.errcode !== 0) {
    const e = new Error(explain(r.errcode, r.errmsg))
    e.code = r.errcode
    throw e
  }
  return r.data?.list || []
}

/**
 * 取某个区间的公众号数据，聚合成 FR-10 的四个字段。
 * @param {{start:string, end:string}} range YYYY-MM-DD，end 不要晚于昨天（当天数据次日 8 点后才准）
 */
export async function fetchWechatMetrics({ start, end }) {
  const cred = getSecret()
  if (!cred.appId || !cred.appSecret) {
    const e = new Error('公众号凭据未配置 —— 去设置页「发布通道」填 AppID 与 AppSecret（发布与取数共用同一套凭据）')
    e.blocker = 'credential'
    throw e
  }

  const token = await getWechatToken()
  const spans = splitSpan(start, end)

  const reader = []
  const fans = []
  const articles = []
  for (const [b, f] of spans) {
    reader.push(...(await datacube('getusersummary', token, b, f)))
    fans.push(...(await datacube('getusercumulate', token, b, f)))
    articles.push(...(await datacube('getarticlesummary', token, b, f)))
  }

  const sumAll = (rows, key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0)

  // 累计粉丝取区间最后一天：中间每天的累计值是历史存量，加起来会重复计
  const lastDay = fans.map((r) => r.ref_date).sort().pop()
  const fansTotal = lastDay ? sumAll(fans.filter((r) => r.ref_date === lastDay), 'cumulate_user') : null

  // 群发次数 ≈ 本期发文数：一次群发可含多篇，msgid 是那一次群发的标识
  const msgIds = new Set(articles.map((r) => r.msgid).filter(Boolean))

  return {
    ok: true,
    fields: {
      primary_metric: '阅读量',
      value: sumAll(articles, 'int_page_read_user'),
      interactions: sumAll(articles, 'share_user') + sumAll(articles, 'add_to_fav_user'),
      fans_total: fansTotal,
      posts: msgIds.size || null
    },
    raw: {
      days: new Set(reader.map((r) => r.ref_date)).size,
      new_user: sumAll(reader, 'new_user'),
      cancel_user: sumAll(reader, 'cancel_user'),
      read_user: sumAll(articles, 'int_page_read_user'),
      share_user: sumAll(articles, 'share_user'),
      fav_user: sumAll(articles, 'add_to_fav_user'),
      msg_count: msgIds.size
    },
    /**
     * 拿不到的要明说，不能让用户以为互动合计是完整的：
     * 官方数据接口不提供「在看」与「评论」数，所以这里的互动只含分享+收藏。
     * 每期口径一致的话纵向仍有可比性，不能跟别的平台横向比。
     */
    notes: [
      '互动合计只含分享 + 收藏：官方数据接口不提供「在看」与「评论」数',
      '阅读量口径是图文页阅读人数（int_page_read_user）',
      '粉丝总数取区间最后一天的累计关注数'
    ]
  }
}

/** 设置页/账号页用它决定要不要显示「从公众号拉取」按钮 */
export function wechatMetricsAvailable() {
  const cred = getSecret()
  return {
    enabled: Boolean(cred.appId && cred.appSecret),
    reason: cred.appId && cred.appSecret ? null : '未配置公众号凭据'
  }
}
