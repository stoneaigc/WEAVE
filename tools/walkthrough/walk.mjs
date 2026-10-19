// 全链路 UI 走查脚本 v2：单进程内跑完，每步独立容错
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
const { chromium } = require('playwright-core')

const OUT = path.resolve(process.argv[2] || '.')
const BASE = 'http://localhost:8787'
const STAGE = process.argv[3] || 'all'

const report = { steps: [], errors: [] }
const errors = []

function log(name, data) {
  report.steps.push({ name, data })
  console.log(`\n===== ${name} =====`)
  console.log(JSON.stringify(data, null, 2).slice(0, 2500))
}

async function step(name, fn) {
  try {
    const r = await fn()
    log(name, r ?? {})
  } catch (e) {
    const msg = String(e.message).split('\n')[0]
    log(name, { ERROR: msg })
    errors.push(`[${name}] ${msg}`)
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: false })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
const page = await ctx.newPage()

page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`[console] ${m.text().slice(0, 300)}`)
})
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message.slice(0, 300)}`))
page.on('requestfailed', (r) =>
  errors.push(`[reqfail] ${r.url().slice(0, 120)} :: ${r.failure()?.errorText}`)
)
page.on('response', (r) => {
  if (r.url().includes('/api/') && r.status() >= 400)
    errors.push(`[http${r.status()}] ${r.url().slice(0, 120)}`)
})

const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), fullPage: true })
const bodyText = () => page.evaluate(() => document.body.innerText)
const btn = (txt) => page.locator('button').filter({ hasText: txt }).first()

async function visit(hash, wait = 2200) {
  await page.goto(`${BASE}${hash}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(wait)
  return bodyText()
}

if (STAGE === 'all' || STAGE === 'board') {
  await step('1 热点看板', async () => {
    const t = await visit('/dashboard', 2500)
    await shot('01-dashboard')
    return {
      统计: t.match(/热点总量[\s\S]{0,60}/)?.[0]?.replace(/\n+/g, ' '),
      平台按钮: t.match(/全部\n([\s\S]{0,50}?)\n按归一热度/)?.[1]?.replace(/\n/g, ' '),
      飙升榜前3: t.match(/飙升榜[\s\S]{0,160}/)?.[0]?.replace(/\n+/g, ' '),
      列表前3: [...t.matchAll(/\n(\d+)\n(\S+)\n(.{0,24})/g)].slice(0, 3).map((m) => m[2] + ' ' + m[3]),
      分页区: t.match(/共[\s\S]{0,50}/)?.[0]?.replace(/\n+/g, ' ')
    }
  })

  await step('2 手动采集', async () => {
    await btn('立即采集').click()
    await page.waitForTimeout(9000)
    const t = await bodyText()
    await shot('02-after-collect')
    return {
      toast: t.split('\n').filter((l) => l.includes('采集')).slice(-1)[0],
      总量: t.match(/热点总量\n\n?(\d+)/)?.[1],
      上次采集: t.match(/上次采集\n\n?([^\n]+)/)?.[1]
    }
  })

  await step('3a 平台筛选(抖音)', async () => {
    await page.locator('button', { hasText: /^抖音$/ }).first().click()
    await page.waitForTimeout(1800)
    const t = await bodyText()
    return {
      前5平台: [...t.matchAll(/\n(\d+)\n(\S+)\n/g)].slice(0, 5).map((m) => m[2]),
      分页区: t.match(/共[^\n]*条[\s\S]{0,40}/)?.[0]?.replace(/\n+/g, ' ')
    }
  })

  await step('3b 回到全部', async () => {
    const buttons = await page
      .locator('button')
      .evaluateAll((els) => els.map((e, i) => `${i}:${e.innerText.trim().slice(0, 10)}`))
    await page.locator('button').nth(0).click()
    await page.waitForTimeout(1500)
    const t = await bodyText()
    return { 按钮清单: buttons.slice(0, 14).join(' | '), 恢复后总量: t.match(/热点总量\n\n?(\d+)/)?.[1] }
  })

  await step('3c 搜索 AI', async () => {
    const input = page.locator('input[placeholder*="搜标题"]')
    await input.fill('AI')
    await input.press('Enter')
    await page.waitForTimeout(1800)
    const t = await bodyText()
    await shot('03-search')
    return {
      条数: t.match(/\n共\s*([\d,]+)\s*条/)?.[1] || t.match(/(\d+)\s*条/)?.[1],
      前3: [...t.matchAll(/\n(\d+)\n(\S+)\n(.{0,26})/g)].slice(0, 3).map((m) => m[2] + ' ' + m[3])
    }
  })

  await step('3d 清空搜索 + 按原始热度排序', async () => {
    const input = page.locator('input[placeholder*="搜标题"]')
    await input.fill('')
    await input.press('Enter')
    await page.waitForTimeout(1500)
    await page.locator('select').first().selectOption('raw')
    await page.waitForTimeout(1800)
    const t = await bodyText()
    return {
      前6: [...t.matchAll(/\n(\d+)\n(\S+)\n(.{0,22})\n\n?([\d.]+\s*[万亿]?)/g)]
        .slice(0, 6)
        .map((m) => `${m[2]} ${m[3]} ${m[4]}`)
    }
  })

  await step('3e 翻页', async () => {
    await page.locator('select').first().selectOption('norm')
    await page.waitForTimeout(1200)
    const nextBtn = page.locator('button').filter({ hasText: /下一页/ }).first()
    const cnt = await nextBtn.count()
    if (!cnt) return { 说明: '未找到下一页按钮' }
    const disabled = await nextBtn.isDisabled()
    if (disabled) return { 说明: '下一页不可点（可能只有一页）' }
    await nextBtn.click()
    await page.waitForTimeout(1800)
    const t = await bodyText()
    await shot('04-page2')
    return {
      首个序号: t.match(/\n(\d+)\n\S+\n/)?.[1],
      分页区: t.match(/共[\s\S]{0,60}/)?.[0]?.replace(/\n+/g, ' ')
    }
  })

  await step('4 转选题', async () => {
    const b = btn('转选题')
    const src = await page.locator('li').first().innerText()
    await b.click()
    await page.waitForTimeout(2000)
    const t = await bodyText()
    return {
      来源: src.split('\n').filter(Boolean).slice(0, 3).join(' | '),
      toast: t.split('\n').filter((l) => l.includes('选题')).slice(-1)[0]
    }
  })
}

if (STAGE === 'all' || STAGE === 'pages') {
  for (const [name, hash, file] of [
    ['5 数据源', '/sources', '05-sources'],
    ['6 选题池', '/topics', '06-topics'],
    ['7 成稿工作台', '/workspace', '07-workspace'],
    ['8 发布管理', '/publish', '08-publish'],
    ['9 账号总览', '/accounts', '09-accounts'],
    ['10 AI模型设置', '/settings', '10-settings']
  ]) {
    await step(name, async () => {
      const t = await visit(hash, 2500)
      await shot(file)
      return { 页面文本: t.replace(/\n{2,}/g, '\n').slice(0, 1600) }
    })
  }
}

console.log('\n===== 错误 / 异常汇总 =====')
console.log(errors.length ? [...new Set(errors)].join('\n') : '(无)')
fs.writeFileSync(
  path.join(OUT, 'report.json'),
  JSON.stringify({ steps: report.steps, errors: [...new Set(errors)] }, null, 2),
  'utf8'
)
await browser.close()
