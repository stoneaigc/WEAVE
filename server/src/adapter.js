/**
 * 多平台适配：纯规则实现，不调用 AI。
 *
 * 为什么不用模型改写？适配本质就是「字数截断 + 语气改写 + 加话题标签」，
 * 这些是确定性规则，交给模型既慢又花 token，还会引入不可控的措辞变化。
 * 这条链路刻意做到不依赖 Key —— 没配 AI 时成稿照样能分发。
 */

export const PLATFORMS = [
  {
    key: 'wechat',
    label: '公众号',
    maxLen: 20000,
    note: '原文分发，保留完整篇幅'
  },
  {
    key: 'xiaohongshu',
    label: '小红书',
    maxLen: 800,
    note: '短句分点 + emoji + 话题标签'
  },
  {
    key: 'zhihu',
    label: '知乎',
    maxLen: 20000,
    note: '保留长文，补一句导语'
  },
  {
    key: 'weibo',
    label: '微博',
    maxLen: 130,
    note: '摘要式，附原文引导'
  },
  {
    key: 'toutiao',
    label: '今日头条',
    maxLen: 5000,
    note: '保留正文，标题强化'
  }
]

/**
 * 中文没有分词库时的朴素切词：2-4 字滑窗 + 停用词剔除 + 重叠合并。
 *
 * 踩过的坑：直接按频次取滑窗词，会抽出「的年轻人」「需要他们」这种
 * 跨词边界的垃圾片段——它们频次高但毫无意义。所以三道过滤：
 * 1. 含停用词的直接丢（的年轻人 → 丢）
 * 2. 与已选词共享 ≥2 字的算重复（辅助养老 vs 助养老创 → 后者丢）
 * 3. 长词优先，短词是长词的碎片时不重复入选
 */
const STOPWORDS = [
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '有', '和', '与', '就',
  '都', '而', '及', '或', '个', '不', '也', '很', '到', '说', '对', '会', '能', '要', '被', '把',
  '让', '给', '从', '还', '又', '再', '只', '好', '多', '大', '小', '上', '下', '里', '中', '为',
  '我们', '你们', '他们', '这个', '那个', '什么', '怎么', '如何', '因为', '所以', '但是', '如果',
  '可以', '需要', '已经', '还是', '这些', '那些', '自己', '知道', '觉得', '可能', '应该', '非常',
  '大家', '现在', '以后', '之前', '之后', '起来', '出来', '过去', '看到', '听到', '想到', '很多',
  '一些', '每个', '各种', '一直', '总是', '真的', '特别', '尤其', '其实', '而且', '并且', '于是',
  '然后', '接着', '最后', '首先', '其次', '方式', '过程', '情况', '问题', '时候', '东西', '一点',
  '甚至', '例如', '比如', '通过', '对于', '关于', '而且', '同时', '只是', '无论', '尽管', '不是',
  '没有', '不再', '已经', '正在', '将会', '能够', '可能', '必须', '需要', '应该', '希望', '似乎'
]

/** 本号的固定标签池：切词质量再好也架不住标题太短，用它兜底 */
const DOMAIN_TAGS = ['AI', '效率工具', '职场', '科技', '干货']

function hasStopword(w) {
  return STOPWORDS.some((s) => w.includes(s))
}

/** 两个词是否共享 ≥overlap 个连续字符（用于判定滑窗重叠） */
function overlaps(a, b, overlap = 2) {
  for (let n = overlap; n <= Math.min(a.length, b.length); n++) {
    for (let i = 0; i + n <= a.length; i++) {
      if (b.includes(a.slice(i, i + n))) return true
    }
  }
  return false
}

const MIN_FREQ = 4
const CN_STOPWORDS = new Set(STOPWORDS)
const EN_STOPWORDS = /^(the|and|for|with|this|that|you|your|are|was|not|app|com|http|https|www|html|png|jpg)$/i

/**
 * 必须承认的边界：没有分词库，滑窗切词一定会切出跨词边界的碎片
 * （「本地部署」能切出「地部」）。与其硬凑一堆半通不通的标签，
 * 不如只挑高置信的：
 *   - 中文：只取正文里反复出现（≥4 次）的 2 字词，最多 2 个
 *   - 英文：术语出现 ≥2 次才收，最多 1 个（"token""app" 这种通名会被过滤）
 *   - 其余位置用领域池兜底
 * 剩下的交给用户改 —— 编辑框里能直接改，这比猜要可靠得多。
 */
function extractTags(title = '', body = '', limit = 5) {
  const t = String(title || '')
  const c = String(body || '')

  const freq = new Map()
  for (const seg of c.match(/[\u4e00-\u9fa5]+/g) || []) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      const w = seg.slice(i, i + 2)
      freq.set(w, (freq.get(w) || 0) + 1)
    }
  }

  const cn = [...freq.entries()]
    .map(([w, n]) => ({ w, n }))
    .filter((x) => x.n >= MIN_FREQ && !CN_STOPWORDS.has(x.w) && !hasStopword(x.w))
    .sort((a, b) => b.n - a.n)

  const picked = []
  for (const it of cn) {
    if (picked.length >= 2) break
    if (picked.some((p) => overlaps(p, it.w))) continue
    picked.push(it.w)
  }

  // 英文术语：按频次取，通名与网址后缀一律排除
  const enFreq = new Map()
  for (const m of `${t} ${c}`.match(/[A-Za-z][A-Za-z0-9+#.]{1,11}/g) || []) {
    enFreq.set(m, (enFreq.get(m) || 0) + 1)
  }
  const enTags = [...enFreq.entries()]
    .filter(([w, n]) => n >= 2 && !EN_STOPWORDS.test(w))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 1)
    .map(([w]) => w.toUpperCase())

  const tags = [...enTags, ...picked]

  for (const d of DOMAIN_TAGS) {
    if (tags.length >= limit) break
    if (!tags.some((x) => x === d || overlaps(x, d, 2))) tags.push(d)
  }

  return tags.slice(0, limit)
}

/** 按整段截断，避免把一句话砍成半截 */
function truncate(text, max) {
  const s = String(text || '').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max)
  const para = cut.lastIndexOf('\n')
  const sentence = Math.max(
    cut.lastIndexOf('。'),
    cut.lastIndexOf('！'),
    cut.lastIndexOf('？')
  )
  const end = para > max * 0.5 ? para : sentence > max * 0.5 ? sentence + 1 : max
  return cut.slice(0, end).trim()
}

function splitParagraphs(text) {
  return String(text || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
}

export function adapt({ title = '', body = '', platform = 'wechat' }) {
  const p = PLATFORMS.find((x) => x.key === platform)
  if (!p) return { ok: false, error: `未知平台：${platform}` }

  const content = String(body || '').trim()
  const tags = extractTags(title, content)
  let out = ''
  let adaptedTitle = title

  if (platform === 'wechat') {
    out = content
  } else if (platform === 'xiaohongshu') {
    // 先截到平台预算内再分段，否则单段虽然短、加起来还是会超字数
    const tail = tags.map((t) => `#${t}`).join(' ')
    const budget = p.maxLen - tail.length - 40
    const short = truncate(content, budget)
    const paras = splitParagraphs(short)
    const bullets = (paras.length > 1 ? paras : [short]).map((x) => x.replace(/^[•·]\s*/, ''))
    const EMOJI = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣']
    out = [
      ...bullets.slice(0, 8).map((b, i) => `${EMOJI[i] || '•'} ${truncate(b, 200)}`),
      '',
      tail
    ].join('\n')
  } else if (platform === 'zhihu') {
    // 短文加导语会变成重复，只在篇幅够长时补
    out = content.length > 300 ? `先说结论：${truncate(content, 100)}\n\n${content}` : content
  } else if (platform === 'weibo') {
    // 微博是单段流，把换行压平，否则排版会散
    out = `${truncate(content.replace(/\s*\n+\s*/g, ' '), p.maxLen)}… 全文见公众号`
  } else if (platform === 'toutiao') {
    out = content
  }

  return {
    ok: true,
    platform: p.key,
    label: p.label,
    title: adaptedTitle,
    body: out,
    tags,
    charCount: out.length,
    truncated: content.length > p.maxLen
  }
}
