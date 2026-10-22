#!/usr/bin/env node
/**
 * 数据同步命令行入口。
 *
 *   npm run data:export             把本机的人工资产写成快照（随后 commit + push）
 *   npm run data:import [--force]   把快照读回本机（换机器开工时用）
 *   npm run data:status             看看本机与快照差多少，判断该导出还是导入
 *
 * 注意：必须用 Node 22 跑（见 .nvmrc）。better-sqlite3 是原生模块，
 * 换 Node 大版本要删掉 server/node_modules 重装。
 */

import path from 'node:path'
import fs from 'node:fs'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..')

const usage = `
织流 · 跨机器数据同步

  npm run data:export              导出 → snapshot/content-hub-data.json（要 commit）
  npm run data:import              导入 ← snapshot（默认会拦截覆盖本地新数据）
  npm run data:import -- --force   忽略冲突强制覆盖
  npm run data:status              对比本机与快照

典型用法（单一写入者纪律）：
  收工  npm run data:export && git add snapshot && git commit -m "data" && git push
  开工  git pull && npm run data:import
`

async function main() {
  const cmd = process.argv[2]
  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) {
    console.log(usage)
    return 0
  }

  // cwd 必须是仓库根 —— SNAPSHOT_DIR 是按 process.cwd() 解析的
  process.chdir(ROOT)

  let mod
  try {
    mod = await import('../src/dataSync.js')
  } catch (e) {
    const msg = String(e.message || e)
    if (/NODE_MODULE_VERSION|was compiled against a different/.test(msg)) {
      console.error('\n✗ better-sqlite3 与当前 Node 版本不匹配。')
      console.error('  这个仓库钉的是 Node 22（见 .nvmrc）。先切版本，再删依赖重装：\n')
      console.error('    nvm use')
      console.error('    rm -rf server/node_modules && npm --prefix server install\n')
      return 1
    }
    console.error('\n✗ 加载数据模块失败：' + msg + '\n')
    return 1
  }

  const { exportSnapshot, importSnapshot, readSnapshot, localSummary, SNAPSHOT_FILE, SNAPSHOT_DIR } = mod

  if (cmd === 'export') {
    const r = exportSnapshot()
    if (!r.ok) {
      console.error('✗ 导出失败：' + r.error)
      return 1
    }
    console.log(`\n✓ 已导出快照 → ${path.relative(ROOT, r.file)}`)
    console.log(`  体积 ${(r.size / 1024).toFixed(1)}KB，${r.total_rows} 行（不含采集流水与密钥）\n`)
    const rows = Object.entries(r.counts).filter(([, n]) => n > 0)
    for (const [t, n] of rows) console.log('    ' + t.padEnd(24) + String(n).padStart(6) + ' 行')
    console.log('\n  接下来在写了数据的这台机器上：')
    console.log('    git add snapshot && git commit -m "data: 同步数据快照" && git push\n')
    return 0
  }

  if (cmd === 'import') {
    const force = process.argv.includes('--force')
    const r = importSnapshot({ force })
    if (!r.ok) {
      if (r.conflict) {
        console.error('\n✗ ' + r.error + '\n')
        for (const d of r.details) console.error('    · ' + d)
        console.error('\n  ' + r.hint + '\n')
      } else {
        console.error('\n✗ 导入失败：' + r.error)
        if (r.backup) console.error('  安全副本在：' + r.backup)
        console.error('')
      }
      return 1
    }
    console.log(`\n✓ 已从快照恢复（快照时间 ${r.exported_at}）`)
    console.log(`  导入前的安全副本：${path.basename(r.backup)}`)
    console.log('  （这个名字不参与每日轮转，确认没问题后可手动删）\n')
    for (const [t, n] of Object.entries(r.applied)) console.log('    ' + t.padEnd(24) + String(n).padStart(6) + ' 行')
    console.log('\n  热点榜单是各机器自己采的，导入后需等一轮采集或重启服务才看得到。\n')
    return 0
  }

  if (cmd === 'status') {
    const local = localSummary()
    const snap = readSnapshot()
    const kb = (f) => (fs.existsSync(f) ? (fs.statSync(f).size / 1024).toFixed(1) + 'KB' : '—')

    console.log('\n本机\t\t\t\t快照')
    console.log('─'.repeat(52))
    console.log(`路径 ${path.relative(ROOT, path.join(process.cwd(), 'data', 'content-hub.db'))}`)
    console.log(`快照 ${path.relative(ROOT, SNAPSHOT_FILE)}  ${kb(SNAPSHOT_FILE)}`)

    if (!snap.ok) {
      console.log(`\n快照：${snap.error}`)
      if (snap.hint) console.log('      ' + snap.hint)
      console.log('')
      return 0
    }

    console.log(`\n快照导出时间：${snap.data.exported_at}\n`)
    console.log('表名'.padEnd(22) + '本机'.padStart(8) + '快照'.padStart(8) + '  差异')
    console.log('─'.repeat(52))
    for (const [t, info] of Object.entries(local)) {
      const s = snap.data.tables[t]
      const n = s ? s.length : null
      if (n === null) continue
      const diff = info.count - n
      const mark = diff === 0 ? '' : diff > 0 ? `  本机多 ${diff}` : `  快照多 ${-diff}`
      console.log(t.padEnd(22) + String(info.count).padStart(8) + String(n).padStart(8) + mark)
    }
    const { diverged, details } = mod.detectDivergence(snap.data)
    if (diverged) {
      console.log('\n⚠ 本机有快照里没有的改动，直接 import 会被拦下：')
      for (const d of details) console.log('    · ' + d)
      console.log('\n  要带走这些改动 → 本机 npm run data:export')
      console.log('  要丢弃这些改动 → npm run data:import -- --force')
    } else {
      console.log('\n本机与快照一致，可以安全 import。')
    }
    console.log('')
    return 0
  }

  console.error('\n✗ 未知命令：' + cmd)
  console.log(usage)
  return 1
}

process.exit(await main())
