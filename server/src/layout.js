/**
 * 排版渲染器：结构化正文（Markdown 子集）→ 公众号可用的内联样式 HTML。
 *
 * 为什么不用 CSS：微信正文会剥掉 <style> 块和 class，只保留元素上的 style 属性。
 * 想让「复制 → 粘贴进公众号后台」之后样式还在，每个视觉属性就只能内联写死。
 * 这是全文件所有 style="..." 存在的唯一理由，不要试图抽成样式表。
 *
 * 支持的 Markdown 子集（刻意很小，够用即止）：
 *   ## 小标题        → 带左侧色条的标题
 *   > 金句           → 引用块
 *   - 要点（连续）   → 一个要点块，条目前缀 ①②③
 *   ---              → 分割线
 *   ![说明](src)     → 插图位
 *   **加粗** `代码`  → 行内格式
 *   其余             → 正文段落
 *
 * 为什么不支持更多：这是给 AI 输出的契约，语法越多模型越容易写错，
 * 写错的部分会原样出现在正文里。子集小 = 出错面小。
 */

export const THEMES = {
  classic: {
    label: '极简留白',
    pageBg: '#ffffff',
    text: '#2f3437',
    heading: '#1f2328',
    muted: '#8b8b8b',
    accent: '#c0392b',
    quoteBg: '#fafafa',
    rule: '#eaeaea'
  },
  paper: {
    label: '纸感暖白',
    pageBg: '#fbf9f4',
    text: '#33302b',
    heading: '#1c2b33',
    muted: '#8a8377',
    accent: '#c0392b',
    quoteBg: '#f3f0e9',
    rule: '#e2ddd2'
  }
}

const FONT =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

/** 要点条目前缀：用带圈数字而不是 CSS 伪元素——伪元素在微信里会被剥掉，字符不会 */
const BULLETS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 行内格式：加粗与代码。
 * 先转义再做标记替换，顺序反了会把用户输入里的尖括号当标签放过去。
 */
function inline(text, t) {
  let s = escapeHtml(text)
  s = s.replace(/`([^`]+)`/g, (_, code) => {
    return `<code style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px;` +
      `background:${t.quoteBg};color:${t.accent};padding:2px 5px;border-radius:3px">${code}</code>`
  })
  s = s.replace(/\*\*([^*]+)\*\*/g, (_, bold) => {
    return `<strong style="font-weight:600;color:${t.heading}">${bold}</strong>`
  })
  // 兜底：模型偶尔会漏掉一个星号，剩下的单个 * 直接去掉，别让它出现在读者眼前
  return s.replace(/\*/g, '')
}

/** 把 Markdown 切成块：连续的列表项/引用行合并成一个块 */
function parseBlocks(md) {
  const lines = String(md || '').split(/\r?\n/)
  const blocks = []
  let i = 0

  while (i < lines.length) {
    const raw = lines[i]
    const line = raw.trim()

    if (!line) {
      i++
      continue
    }

    if (/^(-{3,}|\*{3,})$/.test(line)) {
      blocks.push({ type: 'rule' })
      i++
      continue
    }

    if (/^#{1,6}\s+/.test(line)) {
      blocks.push({ type: 'heading', text: line.replace(/^#{1,6}\s+/, '').trim() })
      i++
      continue
    }

    if (/^>\s?/.test(line)) {
      const items = []
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      blocks.push({ type: 'quote', items })
      continue
    }

    if (/^[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''))
        i++
      }
      blocks.push({ type: 'list', items })
      continue
    }

    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(line)) {
      const m = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/)
      blocks.push({ type: 'image', alt: m[1], src: m[2] })
      i++
      continue
    }

    blocks.push({ type: 'para', text: line })
    i++
  }

  return blocks
}

function blockHtml(block, t) {
  if (block.type === 'heading') {
    return (
      `<section style="margin:30px 0 14px 0">` +
      `<p style="margin:0;font-size:17px;font-weight:600;line-height:1.5;color:${t.heading};` +
      `border-left:4px solid ${t.accent};padding-left:10px">${inline(block.text, t)}</p>` +
      `</section>`
    )
  }

  if (block.type === 'quote') {
    return (
      `<section style="margin:22px 0;padding:16px 18px;background:${t.quoteBg};` +
      `border-left:3px solid ${t.accent};border-radius:6px">` +
      block.items
        .map(
          (x) =>
            `<p style="margin:0 0 8px 0;font-size:16px;line-height:1.75;color:${t.heading}">${inline(x, t)}</p>`
        )
        .join('') +
      `</section>`
    )
  }

  if (block.type === 'list') {
    return (
      `<section style="margin:20px 0;padding:16px 18px;background:${t.quoteBg};border-radius:8px">` +
      block.items
        .map((x, i) => {
          const mark = BULLETS[i] || `${i + 1}.`
          return (
            `<p style="margin:0 0 12px 0;font-size:16px;line-height:1.75;color:${t.text}">` +
            `<span style="color:${t.accent};margin-right:8px">${mark}</span>${inline(x, t)}</p>`
          )
        })
        .join('') +
      `</section>`
    )
  }

  if (block.type === 'rule') {
    // 空元素会被微信剥掉，所以塞一个零宽字符占位，靠 border-top 画出线
    return (
      `<section style="margin:28px 0;border-top:1px solid ${t.rule};height:1px;` +
      `font-size:0;line-height:0">&#8203;</section>`
    )
  }

  if (block.type === 'image') {
    return (
      `<p style="margin:22px 0;text-align:center">` +
      `<img src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt)}" ` +
      `style="max-width:100%;border-radius:8px;display:block;margin:0 auto" />` +
      `</p>` +
      (block.alt
        ? `<p style="margin:6px 0 0 0;text-align:center;font-size:13px;color:${t.muted}"` +
          `>${escapeHtml(block.alt)}</p>`
        : '')
    )
  }

  return (
    `<p style="margin:0 0 18px 0;font-size:16px;line-height:1.8;color:${t.text};` +
    `letter-spacing:0.3px;text-align:justify">${inline(block.text, t)}</p>`
  )
}

/**
 * 没有结构化正文时的退路：把纯散文按空行分段，套上同样的字号行距。
 * 存量成稿没有 outline_md，靠这条不至于退回「一个样式都没有」。
 */
function blocksFromPlain(body) {
  return String(body || '')
    .split(/\n{1,}/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((text) => ({ type: 'para', text }))
}

/**
 * 渲染正文。
 *
 * @param {object}  o
 * @param {string}  o.md       结构化正文（Markdown 子集）；为空则退回 body
 * @param {string}  o.body     纯散文正文，作为退路
 * @param {string}  o.title    可选：置顶大标题（公众号标题是单独字段，正文里通常不再重复）
 * @param {string}  o.theme    皮肤 key，见 THEMES
 * @param {string}  o.footer   可选：尾部引导语，留空则不出现尾部块
 */
export function renderArticle({ md, body, title = '', theme = 'classic', footer = '' } = {}) {
  const t = THEMES[theme] || THEMES.classic
  const hasMd = String(md || '').trim().length > 0
  const blocks = hasMd ? parseBlocks(md) : blocksFromPlain(body)

  let html =
    `<section style="background:${t.pageBg};padding:18px 16px;font-family:${FONT};` +
    `font-size:16px;line-height:1.8;color:${t.text}">`

  if (title) {
    html +=
      `<section style="margin:0 0 24px 0">` +
      `<p style="margin:0;font-size:21px;font-weight:600;line-height:1.4;color:${t.heading}">` +
      `${escapeHtml(title)}</p>` +
      `</section>`
  }

  if (!blocks.length) {
    html += `<p style="margin:0;font-size:16px;color:${t.muted}">（正文为空）</p>`
  } else {
    html += blocks.map((b) => blockHtml(b, t)).join('')
  }

  if (footer) {
    html +=
      `<section style="margin:32px 0 4px 0;padding-top:18px;border-top:1px solid ${t.rule}">` +
      `<p style="margin:0;font-size:14px;line-height:1.7;color:${t.muted}">${escapeHtml(footer)}</p>` +
      `</section>`
  }

  html += `</section>`
  return html
}

/** 给皮肤列表用（前端做选择器） */
export function listThemes() {
  return Object.entries(THEMES).map(([key, v]) => ({ key, label: v.label }))
}

/** 结构化正文 → 纯文本（给平台适配复用，避免各平台各自解析一遍 Markdown） */
export function outlineToText(md) {
  return String(md || '')
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s?/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/\*\*/g, '')
        .trim()
    )
    .filter(Boolean)
    .join('\n')
}
