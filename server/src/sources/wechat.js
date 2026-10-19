/**
 * B 类源 · 按需补搜：微信公众号文章检索
 *
 * 定档依据（docs/结论-数据源定档.md）：
 *   微信没有公开热榜，只能关键词驱动检索；底层是搜狗微信，有反爬限流，
 *   所以**绝不进自动采集轮**，只在选题/成稿阶段由用户主动触发。
 *
 * 实现：调用本机 wechat-article-search skill 的零依赖脚本（node），
 * 用 -o 写临时文件再读，避免 stdout 里混进进度文案导致 JSON 解析失败。
 *
 * 结果只落 materials（素材区），不写 hotspots —— 否则会污染热度榜排序。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const DEFAULT_SCRIPT = path.resolve(
  os.homedir(),
  '.workbuddy/skills/wechat-article-search/scripts/search_wechat.js'
)

export const SCRIPT_PATH = process.env.WECHAT_SEARCH_SCRIPT || DEFAULT_SCRIPT

export function scriptAvailable() {
  return fs.existsSync(SCRIPT_PATH)
}

/** 搜狗返回的中间链接里 & 被转义成 &amp;，直接存会导致点击后跳不过去 */
function cleanUrl(u) {
  return String(u || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, '').trim()
}

/**
 * 按关键词检索公众号文章
 * @returns {Promise<{query:string, articles:Array}>}
 */
export function searchWechat(keyword, { num = 10, days = 0, timeoutMs = 90000 } = {}) {
  if (!scriptAvailable()) {
    const err = new Error(
      `未找到微信检索脚本：${SCRIPT_PATH}。可设置环境变量 WECHAT_SEARCH_SCRIPT 指向 scripts/search_wechat.js`
    )
    err.code = 'NO_SCRIPT'
    throw err
  }

  const n = Math.min(50, Math.max(1, Number(num) || 10))
  const outFile = path.join(os.tmpdir(), `mp-search-${crypto.randomUUID()}.json`)

  return new Promise((resolve, reject) => {
    const args = [SCRIPT_PATH, keyword, '-n', String(n), '-o', outFile]
    if (Number(days) > 0) args.push('-d', String(Math.floor(Number(days))))

    const child = spawn(process.execPath, args, { windowsHide: true })
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('检索超时（90 秒），可能是网络慢或触发了限流，请稍后再试'))
    }, timeoutMs)

    child.stderr.on('data', (b) => (stderr += b.toString()))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(new Error(`无法启动检索脚本：${e.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      let raw = ''
      try {
        raw = fs.readFileSync(outFile, 'utf8')
      } catch {
        // 脚本可能没写出文件
      } finally {
        fs.rmSync(outFile, { force: true })
      }

      if (!raw) {
        reject(
          new Error(
            code === 0
              ? '检索脚本没返回结果，可能是触发了反爬限流（换更少特殊字符的关键词、或稍后再试）'
              : `检索脚本异常退出（code ${code}）：${stderr.slice(0, 200) || '无错误信息'}`
          )
        )
        return
      }

      let j = null
      try {
        j = JSON.parse(raw)
      } catch {
        reject(new Error('检索结果解析失败，请稍后重试'))
        return
      }

      const list = Array.isArray(j.articles) ? j.articles : []
      resolve({
        query: j.query || keyword,
        articles: list.map((a) => ({
          title: stripTags(a.title),
          url: cleanUrl(a.url),
          summary: stripTags(a.summary).slice(0, 300),
          source_account: stripTags(a.source) || '',
          published_at: a.datetime || a.date_text || ''
        }))
      })
    })
  })
}

/** 去重指纹：标题 + 公众号，标题相同但号不同视作不同素材 */
export function materialHash(title, sourceAccount) {
  return crypto
    .createHash('md5')
    .update(`${String(title || '').trim()}|${String(sourceAccount || '').trim()}`)
    .digest('hex')
}
