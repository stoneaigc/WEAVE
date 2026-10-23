// UI 审计：逐屏访问，收集控制台错误、API 异常、文本泄漏与布局溢出
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from './playwright.js'

const BASE = 'http://127.0.0.1:8787'
const OUT = path.resolve(process.argv[2] || '.walkthrough/ui-audit')
fs.mkdirSync(OUT, { recursive: true })

// 数据没铺满时会漏到界面上的占位符 —— 之前 Accounts 白屏就是这类问题的变体
const LEAK = /undefined|NaN|\[object Object\]|Invalid Date|null(?=\s|$)/g

const report = []
const allErrors = []

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await ctx.newPage()

  const perPage = { errors: [] }
  let current = perPage
  page.on('console', (m) => {
    if (m.type() === 'error') current.errors.push(`[console] ${m.text().slice(0, 200)}`)
  })
  page.on('pageerror', (e) => current.errors.push(`[pageerror] ${e.message.slice(0, 200)}`))
  page.on('requestfailed', (r) => current.errors.push(`[reqfail] ${r.url().slice(0, 100)}`))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400)
      current.errors.push(`[http${r.status()}] ${r.url().slice(0, 110)}`)
  })

  // 先看有什么账号，详情页要用真 id
  let firstAccountId = null
  try {
    const r = await fetch(`${BASE}/api/accounts`)
    const j = await r.json()
    firstAccountId = j?.data?.accounts?.[0]?.id ?? j?.data?.items?.[0]?.id ?? null
  } catch (e) {
    console.log('取账号列表失败：' + e.message)
  }
  console.log('首个账号 id =', firstAccountId)

  const routes = [
    ['dashboard', '/dashboard'],
    ['workspace', '/workspace'],
    ['topics', '/topics'],
    ['publish', '/publish'],
    ['sources', '/sources'],
    ['accounts', '/accounts'],
    ['accountDetail', firstAccountId ? `/accounts/${firstAccountId}` : null],
    ['schedules', '/schedules'],
    ['trash', '/trash'],
    ['settings', '/settings']
  ]

  for (const [name, hash] of routes) {
    if (!hash) {
      report.push({ name, skipped: '没有可用账号 id' })
      continue
    }
    current = { errors: [] }
    const rec = { name, url: hash }
    try {
      const resp = await page.goto(`${BASE}${hash}`, { waitUntil: 'domcontentloaded', timeout: 20000 })
      rec.httpStatus = resp?.status()
      await page.waitForTimeout(2600)

      const info = await page.evaluate(() => {
        const b = document.body
        const t = b.innerText || ''
        return {
          textLen: t.length,
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          /**
           * 有没有横向溢出。
           *
           * 必须排除 text-overflow: ellipsis 的元素：truncate 的 span 天生
           * scrollWidth > clientWidth——那正是它被截断的证据，不是布局坏了。
           * 不排除的话看板标题会被逐条误报，真溢出反而淹没在噪音里。
           */
          wideNodes: [...document.querySelectorAll('*')]
            .filter((el) => el.scrollWidth > el.clientWidth + 8 && el.clientWidth > 300)
            .filter((el) => getComputedStyle(el).textOverflow !== 'ellipsis')
            .slice(0, 3)
            .map((el) => `${el.tagName}.${String(el.className).slice(0, 40)} ${el.scrollWidth}>${el.clientWidth}`),
          heading: (document.querySelector('h1,h2,header')?.innerText || '').slice(0, 60).replace(/\n/g, ' '),
          sample: t.slice(0, 300).replace(/\n{2,}/g, '\n')
        }
      })
      Object.assign(rec, info)

      const fullText = await page.evaluate(() => document.body.innerText || '')
      const allLeaks = [...new Set([...fullText.matchAll(LEAK)].map((m) => m[0]))]
      rec.leaks = allLeaks

      rec.blank = fullText.trim().length < 40
      rec.errors = [...new Set(current.errors)].slice(0, 6)

      await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true })
    } catch (e) {
      rec.error = String(e.message).split('\n')[0]
    }
    report.push(rec)
    allErrors.push(...(rec.errors || []), rec.error ? [`[${name}] ${rec.error}`] : [])
  }

  await browser.close()

  console.log('\n===== 逐屏结果 =====')
  console.log('页面'.padEnd(16), 'HTTP'.padEnd(6), '文本长'.padEnd(7), '横向溢出', '  泄漏/异常')
  console.log('─'.repeat(78))
  for (const r of report) {
    if (r.skipped) { console.log(r.name.padEnd(16), '-- 跳过：' + r.skipped); continue }
    const flag = []
    if (r.blank) flag.push('疑似白屏')
    if (r.leaks?.length) flag.push('文本泄漏:' + r.leaks.join(','))
    if (r.overflowX) flag.push(`溢出 ${r.scrollW}>${r.clientW}`)
    if (r.errors?.length) flag.push('错误 ' + r.errors.length)
    if (r.error) flag.push('异常:' + r.error)
    console.log(
      String(r.name).padEnd(16),
      String(r.httpStatus).padEnd(6),
      String(r.textLen).padEnd(7),
      String(r.overflowX ? 'YES' : '-').padEnd(8),
      flag.length ? flag.join(' | ') : 'OK'
    )
  }

  console.log('\n===== 明细 =====')
  for (const r of report) {
    if (r.skipped) continue
    if (r.errors?.length || r.error || r.leaks?.length || r.wideNodes?.length) {
      console.log(`\n### ${r.name}`)
      if (r.heading) console.log('  标题:', r.heading)
      if (r.leaks?.length) console.log('  泄漏词:', r.leaks.join(', '))
      if (r.errors?.length) r.errors.forEach((e) => console.log('  ' + e))
      if (r.error) console.log('  异常: ' + r.error)
      if (r.wideNodes?.length) r.wideNodes.forEach((w) => console.log('  横向溢出节点: ' + w))
    }
  }

  console.log('\n===== 错误汇总（去重）=====')
  console.log(allErrors.length ? [...new Set(allErrors)].join('\n') : '(无)')

  fs.writeFileSync(path.join(OUT, 'audit.json'), JSON.stringify(report, null, 2), 'utf8')
}

await main()
