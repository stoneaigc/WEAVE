/**
 * 粘贴式指标识别：把用户从平台后台复制的一段文本，解析成四个字段。
 *
 * 为什么要这个东西，而不是直接去平台抓：
 * 调研下来四个平台里只有公众号有官方取数接口（datacube），且必须**已认证**；
 * 抖音要实名+应用审核（个人自媒体过审率低），小红书开放平台只面向商家电商，
 * B站没有创作者数据 API。剩下能走的路是爬虫 / 复用浏览器登录态 ——
 * 那是合规风险加长期维护负担（平台前端接口改一次就得改一次解析器），
 * 对一个要自用很多年的单机工具不划算。
 *
 * 但「每周登上四个后台，把数字手工敲进来」这件事本身是真实摩擦。
 * 而用户每周本来就要去后台看内容表现 —— **人已经在那个页面上了**，
 * 那就把「抄数字」这一步省掉：复制一段文本粘回来，字段名不用猜位置不用找。
 * 零 API Key、零资质、平台改版最多导致「这一期没解析出来」，不会崩。
 *
 * 三条硬规则：
 *   1. **不猜**。解析不出来就是 null，留给人工填 —— 一个填错的数字会带歪
 *      后面几期的健康分基线，比漏填更糟。
 *   2. **标签与数字之间不许跨第二个汉字**。正则用「别名 + 分隔符 + 数字」，
 *      天然挡掉「阅读量 分享次数 收藏次数 100」这种表头行：
 *      别名后面紧跟的不是数字，就不匹配。
 *   3. **同一个数字只归属一个字段**。「点赞 100」会同时被别名「点赞」和「赞」
 *      命中，按别名长度降序 + 数字位置去重，防止互动合计被重复相加。
 */

/** 数字（含千分位与中文/英文单位） */
const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)\\s*(亿|万|w|W|k|K)?'
/** 别名与数字之间允许的分隔符。刻意不含汉字，这是规则 2 的实现 */
const GAP = '[:：=,\\s、/|]*'

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 每个平台一组别名。顺序 = 优先级，长的写在前面（规则 3 依赖长度排序，
 * 这里按语义排主要是为了 human-readable）。
 * primary.label 是回填到 primary_metric 的字段名。
 */
const DICT = {
  公众号: {
    primary: { label: '阅读量', aliases: ['阅读人数', '阅读人次', '阅读量', '送达人数', '阅读'] },
    interactions: ['在看数', '点赞数', '在看', '点赞', '赞', '留言数', '评论数', '留言', '评论', '收藏数', '收藏', '分享数', '转发数', '分享', '转发'],
    fans: ['关注人数', '总用户数', '累计用户数', '累计关注', '粉丝总数', '粉丝数', '粉丝'],
    posts: ['群发次数', '发文数', '发布数', '原创数', '发文', '发布']
  },
  抖音: {
    primary: { label: '播放量', aliases: ['播放量', '作品播放量', '播放次数', '播放'] },
    interactions: ['点赞数', '点赞', '赞', '评论数', '评论', '收藏数', '收藏', '分享数', '转发数', '分享', '转发'],
    fans: ['粉丝总数', '粉丝数', '粉丝'],
    posts: ['作品数', '发布作品数', '作品总量', '作品', '发布']
  },
  小红书: {
    primary: { label: '曝光量', aliases: ['曝光量', '曝光数', '浏览量', '曝光', '浏览'] },
    interactions: ['点赞数', '点赞', '赞', '收藏数', '收藏', '评论数', '评论', '分享数', '分享'],
    fans: ['粉丝总数', '粉丝数', '粉丝'],
    posts: ['笔记数', '发布笔记数', '笔记总量', '笔记', '发布']
  },
  B站: {
    primary: { label: '播放量', aliases: ['播放量', '总播放数', '播放数', '播放'] },
    interactions: ['点赞数', '点赞', '赞', '投币数', '投币', '收藏数', '收藏', '评论数', '评论', '分享数', '分享'],
    fans: ['粉丝总数', '粉丝数', '粉丝'],
    posts: ['稿件数', '视频数', '投稿数', '稿件', '作品']
  },
  视频号: {
    primary: { label: '播放量', aliases: ['播放量', '播放人数', '播放'] },
    interactions: ['点赞数', '点赞', '赞', '评论数', '评论', '收藏数', '收藏', '分享数', '分享'],
    fans: ['关注人数', '粉丝总数', '粉丝数', '粉丝'],
    posts: ['发表数', '发布数', '作品数', '发布']
  }
}

/** 没收录的平台用通用词表兜底，至少把主指标和粉丝捞出来 */
const FALLBACK = {
  primary: { label: '阅读量', aliases: ['播放量', '曝光量', '阅读量', '阅读人数', '播放', '曝光', '阅读'] },
  interactions: ['点赞数', '点赞', '赞', '评论数', '评论', '收藏数', '收藏', '分享数', '分享', '转发'],
  fans: ['粉丝总数', '粉丝数', '粉丝'],
  posts: ['发布数', '作品数', '发文数', '发布']
}

/** 12.3万 / 1,234 / 5.6w → 123000 / 1234 / 56000 */
export function toNumber(rawDigits, unit) {
  const n = parseFloat(String(rawDigits).replace(/,/g, ''))
  if (!Number.isFinite(n)) return null
  const factor = { 亿: 1e8, 万: 1e4, w: 1e4, W: 1e4, k: 1e3, K: 1e3 }[unit || ''] ?? 1
  return Math.round(n * factor)
}

function findAll(text, aliases, field) {
  const out = []
  for (const alias of aliases) {
    const re = new RegExp(`${escape(alias)}${GAP}${NUM}`, 'gi')
    let m
    while ((m = re.exec(text)) !== null) {
      const n = toNumber(m[1], m[2])
      if (n == null) continue
      // 数字在原文中的绝对位置：group 1 的起点 + 它自身的索引
      const numStart = m.index + m[0].lastIndexOf(m[1])
      out.push({ field, alias, n, raw: m[0].trim(), start: numStart, end: numStart + m[1].length })
      if (m.index === re.lastIndex) re.lastIndex++
    }
  }
  return out
}

/**
 * @param {string} text 用户粘贴的原文
 * @param {string} platform 账号所属平台，决定用哪套别名
 */
export function parseMetrics(text, platform = '') {
  const dict = DICT[platform] || FALLBACK
  const src = String(text || '')
  if (!src.trim()) return { ok: false, error: '粘贴内容是空的', fields: emptyFields(dict), missed: allFields() }

  // 全角/半角、制表符归一。换行保留语义即可，正则的 GAP 已经能吃掉它
  const norm = src
    .replace(/\r/g, '')
    .replace(/[\u00a0]/g, ' ')
    .replace(/[（）()]/g, ' ')

  const groups = {
    primary: findAll(norm, dict.primary.aliases, 'primary'),
    interactions: findAll(norm, dict.interactions, 'interactions'),
    fans: findAll(norm, dict.fans, 'fans'),
    posts: findAll(norm, dict.posts, 'posts')
  }

  // 规则 3：别名长的优先，同位置的数字只认一次
  const all = [...groups.primary, ...groups.interactions, ...groups.fans, ...groups.posts].sort(
    (a, b) => b.alias.length - a.alias.length || a.start - b.start
  )

  const accepted = []
  const usedRanges = []
  for (const cand of all) {
    const overlapped = usedRanges.some((r) => cand.start < r.end && cand.end > r.start)
    if (overlapped) continue
    accepted.push(cand)
    usedRanges.push({ start: cand.start, end: cand.end })
  }

  const pick = (f) => accepted.find((x) => x.field === f) || null
  const primary = pick('primary')
  const fans = pick('fans')
  const posts = pick('posts')
  const parts = accepted.filter((x) => x.field === 'interactions')

  const fields = {
    primary_metric: dict.primary.label,
    value: primary ? primary.n : null,
    interactions: parts.length ? parts.reduce((s, x) => s + x.n, 0) : null,
    fans_total: fans ? fans.n : null,
    posts: posts ? posts.n : null
  }

  const missed = allFields().filter((k) => fields[k] === null || fields[k] === undefined)
  const hitCount = [primary, fans, posts].filter(Boolean).length + (parts.length ? 1 : 0)

  return {
    ok: hitCount > 0,
    platform: platform || '',
    // 这个平台有没有专用规则 —— 前端要靠它提示「用的是通用识别，可能不准」
    dict_used: DICT[platform] ? platform : '通用',
    hit_count: hitCount,
    fields,
    hit: {
      primary: primary && { alias: primary.alias, raw: primary.raw, n: primary.n },
      fans: fans && { alias: fans.alias, raw: fans.raw, n: fans.n },
      posts: posts && { alias: posts.alias, raw: posts.raw, n: posts.n },
      interactions: parts.map((x) => ({ alias: x.alias, raw: x.raw, n: x.n }))
    },
    missed
  }
}

function emptyFields(dict) {
  return { primary_metric: dict.primary.label, value: null, interactions: null, fans_total: null, posts: null }
}

function allFields() {
  return ['value', 'interactions', 'fans_total', 'posts']
}
