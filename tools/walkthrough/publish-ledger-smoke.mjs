// 发布台账 UI 冒烟：真的在页面上点一遍「记发布 → 台账出现 → 删掉」
// 不是截图核对，是断言页面文本里出现了预期内容
import path from 'node:path'
import { chromium } from './playwright.js'

const BASE = 'http://127.0.0.1:8787'
const OUT = path.resolve(process.argv[2] || '.walkthrough/publish-smoke')
const fails = []

function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' :: ' + extra : ''}`)
  if (!cond) fails.push(name)
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1200 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)))
page.on('response', (r) => {
  if (r.url().includes('/api/') && r.status() >= 400) errors.push(`http${r.status()} ${r.url()}`)
})

await page.goto(`${BASE}/publish`, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(2500)

const body = () => page.evaluate(() => document.body.innerText)

check('台账区块存在', (await body()).includes('发布台账'))
check('空态文案正确', (await body()).includes('还没有发布记录'))

// 第一篇成稿点「记发布」
await page.locator('button', { hasText: '记发布' }).first().click()
await page.waitForTimeout(300)
check('补记表单展开', (await body()).includes('记入台账'))

const title = await page.locator('li p.text-\\[13px\\].font-medium').first().innerText()
await page.locator('button', { hasText: '记入台账' }).first().click()
await page.waitForTimeout(1500)

const after = await body()
check('台账出现该条', after.includes(title), title)
check('成稿状态转为已发布', after.includes('已发布'))
check('概览计数变成 1', /累计 1/.test(after))
check('平台标签已渲染', after.includes('公众号') || after.includes('小红书'))

await page.screenshot({ path: path.join(OUT, 'publish-ledger.png'), fullPage: true })

// 删掉，恢复现场
page.once('dialog', (d) => d.accept())
await page.locator('button', { hasText: '删' }).last().click()
await page.waitForTimeout(1200)
check('删除后回到空态', (await body()).includes('还没有发布记录'))

check('无控制台/接口错误', errors.length === 0, errors.join(' | '))

await browser.close()
console.log(fails.length ? `\n失败 ${fails.length} 项：${fails.join('、')}` : '\n全部通过')
process.exit(fails.length ? 1 : 0)
