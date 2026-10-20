/**
 * 统一解析 playwright。
 *
 * 以前每个走查脚本顶部都写着同一行：
 *   const require = createRequire('F:/Program_Files/nodejs/node_global/node_modules/@playwright/cli/')
 * 这是某台机器的绝对路径 —— 换台电脑、换个 Node 安装方式，脚本直接跑不起来。
 * README 里那句「可复用作回归」也就落空了。
 *
 * 这里改成按候选顺序依次尝试：
 *   1. PLAYWRIGHT_MODULE 环境变量指定的包名或路径
 *   2. 本脚本所在目录往上找 node_modules（推荐：npm i -D playwright-core）
 *   3. 全局 npm root 下的 playwright-core / playwright
 * 失败时给出具体该装什么，而不是抛一段看不懂的 MODULE_NOT_FOUND。
 */

import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** npm root -g 的目录，拿不到就跳过这一档 */
function globalRoot() {
  try {
    return execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return ''
  }
}

function candidates() {
  const list = [process.env.PLAYWRIGHT_MODULE, 'playwright-core', 'playwright']
  const root = globalRoot()
  if (root) {
    for (const name of ['playwright-core', 'playwright']) {
      list.push(path.join(root, name))
      // 全局装的往往是 CLI，真正的包在它下面
      list.push(path.join(root, '@playwright', 'cli', 'node_modules', name))
    }
  }
  return list.filter(Boolean)
}

function load() {
  const tried = []
  for (const target of candidates()) {
    const isPath = target.includes(path.sep) || /^[A-Za-z]:/.test(target)
    try {
      const req = isPath ? createRequire(path.resolve(target, 'index.js')) : createRequire(import.meta.url)
      const mod = req(isPath ? target : target)
      if (mod?.chromium) return mod.chromium
      tried.push(`${target}（已加载但缺 chromium 导出）`)
    } catch (e) {
      // 路径不存在时 require 会抛 MODULE_NOT_FOUND，继续试下一个候选
      tried.push(target)
    }
  }
  throw new Error(
    '找不到 playwright，无法运行走查脚本。解决办法二选一：\n' +
      '  1) 在本机安装：npm i -D playwright-core（推荐，版本随仓库走）\n' +
      '  2) 用环境变量指向已有安装：PLAYWRIGHT_MODULE=D:/xxx/node_modules/playwright-core node flow9.mjs\n' +
      `已尝试：${tried.join(' / ')}`
  )
}

export const chromium = load()
export const hasLocalInstall = () => fs.existsSync(path.resolve(__dirname, '..', '..', 'node_modules', 'playwright-core'))
