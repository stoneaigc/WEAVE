import Database from 'better-sqlite3'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { rescoreRow } from './heat.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = path.resolve(__dirname, '../../data')

fs.mkdirSync(DATA_DIR, { recursive: true })

const db = new Database(path.join(DATA_DIR, 'content-hub.db'))
db.pragma('journal_mode = WAL')

/**
 * 建表前先记下哪些表是「这次才出现的」。
 * migrate() 里的补建逻辑要靠它判断"是不是新表"——一旦 CREATE TABLE IF NOT EXISTS
 * 跑完，这个信息就没了，之后每次启动都只会看到"表已存在"。
 */
const preExistingTables = new Set(
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
)

db.exec(`
CREATE TABLE IF NOT EXISTS sources (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  platform        TEXT NOT NULL,
  type            TEXT NOT NULL DEFAULT 'http',
  endpoint        TEXT,
  parser_json     TEXT,
  enabled         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'unknown',
  last_fetched_at TEXT,
  circuit_until   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS hotspots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  source_key    TEXT,
  title         TEXT NOT NULL,
  title_hash    TEXT NOT NULL,
  url           TEXT,
  summary       TEXT,
  heat_raw      REAL NOT NULL DEFAULT 0,
  heat_norm     REAL NOT NULL DEFAULT 0,
  peak_heat     REAL NOT NULL DEFAULT 0,
  rank_no       INTEGER,
  first_seen_at TEXT,
  fetched_at    TEXT,
  -- 去重键是 (source_key, title_hash) 而非 (platform, title_hash)：
  -- AIHOT 的热点榜与资讯流同属一个平台但量纲不同，按平台去重会让后采的源覆盖先采的条目。
  -- 注意 SQLite 视 NULL 互不相同，历史遗留的 source_key=NULL 行不会受此约束。
  UNIQUE(source_key, title_hash)
);

-- AIHOT 每日日报：一天一条的结构化摘要（lead + 分板块 items）。
-- 刻意不塞进 hotspots —— 它不是榜单条目，没有热度值，
-- 塞进去会被「源内百分位归一」算成一个恒等于 100 的怪东西，还会污染跨源排序。
CREATE TABLE IF NOT EXISTS ai_daily (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  date           TEXT NOT NULL,
  lead_title     TEXT,
  lead_paragraph TEXT,
  window_start   TEXT,
  window_end     TEXT,
  generated_at   TEXT,
  url            TEXT,
  raw_json       TEXT,
  fetched_at     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_daily_date ON ai_daily(date);

CREATE TABLE IF NOT EXISTS hotspot_heat_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  hotspot_id  INTEGER NOT NULL,
  fetched_at  TEXT NOT NULL,
  heat        REAL NOT NULL DEFAULT 0,
  FOREIGN KEY (hotspot_id) REFERENCES hotspots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_heat_log_hotspot ON hotspot_heat_log(hotspot_id, fetched_at);

CREATE TABLE IF NOT EXISTS topics (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source_topic_id INTEGER,
  title           TEXT NOT NULL,
  platform        TEXT,
  summary         TEXT,
  url             TEXT,
  status          TEXT NOT NULL DEFAULT 'pending',
  from_hot        INTEGER NOT NULL DEFAULT 0,
  from_monitor    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- 素材区（FR-08 B 类按需补搜）：关键词触发的微信文章检索结果，
-- 刻意不写 hotspots —— 否则会污染自动采集轮的热度榜排序
CREATE TABLE IF NOT EXISTS materials (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  keyword       TEXT NOT NULL,
  title         TEXT NOT NULL,
  url           TEXT,
  summary       TEXT,
  source_account TEXT,
  published_at  TEXT,
  content_hash  TEXT NOT NULL,
  used          INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_hash ON materials(content_hash);
CREATE INDEX IF NOT EXISTS idx_materials_keyword ON materials(keyword);

CREATE TABLE IF NOT EXISTS drafts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id   INTEGER,
  title      TEXT,
  body       TEXT,
  status     TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS draft_versions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id   INTEGER NOT NULL,
  platform   TEXT NOT NULL,
  body       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(draft_id, platform)
);

CREATE TABLE IF NOT EXISTS accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  name          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',
  baseline_json TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS metrics (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id     INTEGER NOT NULL,
  period         TEXT NOT NULL DEFAULT 'week',
  period_start   TEXT NOT NULL,
  period_end     TEXT,
  primary_metric TEXT,
  value          REAL,
  interactions   REAL,
  fans_total     REAL,
  posts          INTEGER,
  source         TEXT NOT NULL DEFAULT 'manual',
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(account_id, period, period_start)
);

CREATE TABLE IF NOT EXISTS posts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id    INTEGER NOT NULL,
  title         TEXT,
  published_at  TEXT,
  primary_value REAL,
  interactions  REAL,
  content_type  TEXT,
  word_count    INTEGER,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS diagnoses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  model      TEXT,
  summary    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS diagnosis_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  diagnosis_id INTEGER NOT NULL,
  priority    TEXT,
  problem     TEXT,
  basis       TEXT,
  action      TEXT,
  adopted     INTEGER NOT NULL DEFAULT 0,
  to_topic_id INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

/**
 * 通知通道 —— 定时任务跑完之后把结果送到哪儿。
 * 只做「出方向 webhook」这一种形态：企业微信/飞书/钉钉的群机器人都是
 * 一个 URL + 可选加签，通用 webhook 则是把同样的 JSON 发给你自己的服务
 * （想接 Octop / n8n / 自建中转，选 generic 即可）。
 * 不实现 SMTP：配邮件要管发件箱、端口、授权码，单机自用不值当。
 */
CREATE TABLE IF NOT EXISTS notify_channels (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  type       TEXT NOT NULL DEFAULT 'wecom',
  webhook    TEXT NOT NULL,
  secret     TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

/**
 * 定时任务 —— 每一条都是「什么类型 + 什么节奏 + 送到哪个通道」。
 * next_run_at 落库而不是只放内存：服务重启后还能接上，
 * 不会出现「昨晚该跑的今天一开机全补一遍」。
 */
CREATE TABLE IF NOT EXISTS schedules (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,
  config_json  TEXT,
  kind         TEXT NOT NULL DEFAULT 'daily',
  time_of_day  TEXT,
  weekdays     TEXT,
  interval_min INTEGER,
  channel_id   INTEGER,
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_run_at  TEXT,
  next_run_at  TEXT,
  last_status  TEXT,
  last_message TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS schedule_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id  INTEGER NOT NULL,
  started_at   TEXT NOT NULL,
  finished_at  TEXT,
  status       TEXT NOT NULL,
  duration_ms  INTEGER,
  message      TEXT,
  notified     INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(schedule_id) REFERENCES schedules(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_schedule_runs_task ON schedule_runs(schedule_id, id DESC);

/**
 * 发布台账 —— 「哪一篇在哪个平台什么时候发出去了」的唯一事实来源。
 *
 * 以前只靠 drafts.status='published' 这一个布尔位，它答不了三件事：
 * 哪天发的、发在哪个平台、同一篇发过几次。而 PRD 的「发布转化」
 * 和「本周已发」都在问这些，于是那两个数一直是用成稿状态凑出来的近似值
 * （还被「发完又改了一次稿」这种操作污染）。
 *
 * way 区分两种来源：
 *   auto   —— 走 publishers.js 自动通道发出去的，带 remote_id
 *   manual —— 复制粘贴手动发的，用户在发布页补记一笔
 * 两种都算已发布，但追溯时能分清是系统发的还是人发的。
 */
CREATE TABLE IF NOT EXISTS publishes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id     INTEGER,
  title        TEXT,
  platform     TEXT NOT NULL,
  way          TEXT NOT NULL DEFAULT 'manual',
  status       TEXT NOT NULL DEFAULT 'success',
  url          TEXT,
  remote_id    TEXT,
  note         TEXT,
  published_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_publishes_time ON publishes(published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_publishes_draft ON publishes(draft_id);

/**
 * 回收站 —— 删掉的东西整行搬进来，而不是在原表上打个「已删」标记。
 * 理由写在 trash.js 顶部：topics / materials 上有唯一索引，
 * 软删除的行会继续占着唯一位，等于顺手改掉了「删除」的语义。
 */
CREATE TABLE IF NOT EXISTS trash (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  entity       TEXT NOT NULL,
  ref_id       INTEGER NOT NULL,
  title        TEXT,
  payload_json TEXT NOT NULL,
  children_json TEXT,
  deleted_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_trash_time ON trash(deleted_at DESC, id DESC);
`)

/**
 * 轻量迁移：老库缺列时补齐（不破坏已有数据）
 * - sources.key        ：源的稳定标识，与采集器注册表对齐
 * - hotspots.source_key：热度归一必须「按源」算，不能按平台
 *   （AIHOT 两个源同属一个平台但量纲不同，混在一起归一会把排序算歪）
 */
function migrate() {
  const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
  const srcCols = colsOf('sources')
  if (!srcCols.includes('key')) db.exec('ALTER TABLE sources ADD COLUMN key TEXT')
  const hotCols = colsOf('hotspots')
  if (!hotCols.includes('source_key')) db.exec('ALTER TABLE hotspots ADD COLUMN source_key TEXT')
  // 排名序：百度这类源没有原生热度值，只有榜位，热度列应该显示「#N」而不是换算出来的假数字
  if (!hotCols.includes('rank_no')) db.exec('ALTER TABLE hotspots ADD COLUMN rank_no INTEGER')
  // 源特有的附加字段（AIHOT 的 source.name / signalCount 等）：不参与排序，但下游会用到
  if (!hotCols.includes('meta_json')) db.exec('ALTER TABLE hotspots ADD COLUMN meta_json TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_key ON sources(key)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_hotspots_source ON hotspots(source_key)')

  // 选题池：hotspot_id 记录来源热点，部分唯一索引保证同一热点只能转一次
  const topicCols = colsOf('topics')
  if (!topicCols.includes('hotspot_id')) db.exec('ALTER TABLE topics ADD COLUMN hotspot_id INTEGER')
  if (!topicCols.includes('note')) db.exec('ALTER TABLE topics ADD COLUMN note TEXT')
  // 素材区转来的选题（FR-08），与「热点转来 / 诊断转来」并列，便于按来源筛选
  if (!topicCols.includes('from_material')) db.exec('ALTER TABLE topics ADD COLUMN from_material INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_topics_hotspot ON topics(hotspot_id) WHERE hotspot_id IS NOT NULL')

  // 成稿：记录生成耗时与模型，便于统计 AI 实际使用量
  const draftCols = colsOf('drafts')
  if (!draftCols.includes('model')) db.exec('ALTER TABLE drafts ADD COLUMN model TEXT')
  if (!draftCols.includes('cost_ms')) db.exec('ALTER TABLE drafts ADD COLUMN cost_ms INTEGER')
  if (!draftCols.includes('word_count')) db.exec('ALTER TABLE drafts ADD COLUMN word_count INTEGER')
  if (!draftCols.includes('ai_generated')) db.exec('ALTER TABLE drafts ADD COLUMN ai_generated INTEGER NOT NULL DEFAULT 0')

  // 自定义源（FR-07）：builtin=1 的是内置源（不可删）；声明式配置复用已有的 parser_json 列
  if (!srcCols.includes('builtin')) db.exec('ALTER TABLE sources ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0')

  // 素材区（FR-08）：topic_id 记录「转选题」的去重依据；used 标记已引用
  const matCols = colsOf('materials')
  if (!matCols.includes('topic_id')) db.exec('ALTER TABLE materials ADD COLUMN topic_id INTEGER')
  if (!matCols.includes('used')) db.exec('ALTER TABLE materials ADD COLUMN used INTEGER NOT NULL DEFAULT 0')

  // 账号：手动标记「疑似限流 / 违规」，作为预警规则的第四条来源（FR-14）
  const accCols = colsOf('accounts')
  if (!accCols.includes('flag')) db.exec('ALTER TABLE accounts ADD COLUMN flag TEXT')
  if (!accCols.includes('flag_note')) db.exec('ALTER TABLE accounts ADD COLUMN flag_note TEXT')

  // 诊断：整体结论此前只在接口里返回、不落库，刷新页面就没了
  const diagCols = colsOf('diagnoses')
  if (!diagCols.includes('summary')) db.exec('ALTER TABLE diagnoses ADD COLUMN summary TEXT')

  /**
   * 单篇表现（FR-12.2）：只靠标题和数字做不出「哪类内容有效」的结论，
   * 补两个最能支撑对比的字段——
   *   content_type：栏目/类型（工具实测 / 观点 / 教程…），自由文本，可留空
   *   word_count  ：正文字数，用来回答「长文还是短文效果好」
   * 两个都允许为空：录的时候拿不到就别录，凑字段只会让用户放弃录入。
   */
  const postCols = colsOf('posts')
  if (!postCols.includes('content_type')) db.exec('ALTER TABLE posts ADD COLUMN content_type TEXT')
  if (!postCols.includes('word_count')) db.exec('ALTER TABLE posts ADD COLUMN word_count INTEGER')

  // 归档落点（飞书知识库）：记下来一是能在列表里显示"已归档"，
  // 二是防止同一个按钮点两下在知识库长出两篇同名文档——那边没有我们的回收站
  if (!draftCols.includes('archive_url')) db.exec('ALTER TABLE drafts ADD COLUMN archive_url TEXT')
  if (!draftCols.includes('archived_at')) db.exec('ALTER TABLE drafts ADD COLUMN archived_at TEXT')

  /**
   * 排版用的结构化正文（Markdown 子集），与 body 并存而不是替换它。
   *
   * 为什么不直接把 body 改成 Markdown：body 是纯散文，多平台适配（adapter.js）、
   * 公众号发布（publishers.bodyToHtml）、飞书归档（larkWiki）三处都在消费它，
   * 改语义会一次性波及这三条链路，而历史成稿的 body 也不该被悄悄重写。
   * 所以它只是一份「可选的排版源」：有就按它渲染，没有排版器退回按 body 分段。
   */
  if (!draftCols.includes('outline_md')) db.exec('ALTER TABLE drafts ADD COLUMN outline_md TEXT')

  backfillPublishes()
  migrateOnce()
}

/**
 * 发布台账补建（只在表是本次新建时跑一次）。
 *
 * 老库里已经标成「已发布」的成稿，不能因为建了新表就凭空不算数——
 * 否则用户一升级就会看到「本周已发」从 3 变成 0，只会理解成数据丢了。
 * 所以建表时把这些成稿补成 manual 记录。
 *
 * 平台只能填 unknown：老数据压根没记录发到哪儿，硬猜一个比留空更糟
 * （会让人以为「这篇发在小红书」）。note 里写明这是迁移补的，可删。
 *
 * 为什么用「表是不是刚建」当开关，而不是记一个水位：
 * 用户之后删掉某条补记是正常操作，不该在下次启动时被重新灌回来。
 */
function backfillPublishes() {
  if (preExistingTables.has('publishes')) return

  const rows = db
    .prepare("SELECT id, title, updated_at FROM drafts WHERE status = 'published'")
    .all()
  if (!rows.length) return

  const insert = db.prepare(
    `INSERT INTO publishes (draft_id, title, platform, way, status, note, published_at, created_at)
     VALUES (?, ?, 'unknown', 'manual', 'success', ?, ?, datetime('now','localtime'))`
  )
  const tx = db.transaction((list) => {
    for (const r of list) {
      insert.run(r.id, r.title, '迁移自建表前已标为「已发布」的成稿，平台未记录', r.updated_at)
    }
  })
  tx(rows)
}

/** SQLite 自带的 schema 版本号 —— 单调递增，用来给「一次性数据迁移」打水位 */
const SCHEMA_VERSION = 3

/**
 * 一次性迁移。
 *
 * 为什么不继续用上面的「缺列就补」写法：那个套路只能表达"加了一列"，
 * 表达不了"这一批存量数据要不要做一次转换"。这类迁移跑两次就坏
 * （比如时区转两次会偏移 16 小时），必须有一个只增不减的水位
 */
function migrateOnce() {
  const current = Number(db.pragma('user_version', { simple: true }) || 0)
  if (current >= SCHEMA_VERSION) return

  if (current < 1) {
    migrateToLocalTime()
    db.pragma('user_version = 1')
  }
  if (current < 2) {
    rebuildHotspotsUniqueKey()
    db.pragma('user_version = 2')
  }
  if (current < 3) {
    rescaleHeatNorm()
    db.pragma('user_version = 3')
  }
}

/**
 * v3 · 热度归一从「源内百分位」改成「按指标族标定」，存量分数需要重算。
 *
 * 只改 heat_norm，绝不碰 heat_raw —— raw 是原始事实，
 * 只要它还在，任何时候都能重新算出分数来。
 * 未登记指标族的源（用户自定义源）跳过，保持旧值。
 */
function rescaleHeatNorm() {
  const rows = db.prepare('SELECT id, source_key, heat_raw, rank_no FROM hotspots').all()
  if (!rows.length) return
  const upd = db.prepare('UPDATE hotspots SET heat_norm = ? WHERE id = ?')
  const tx = db.transaction(() => {
    let n = 0
    for (const r of rows) {
      const score = rescoreRow(r.source_key, r.heat_raw, r.rank_no)
      if (score == null) continue
      upd.run(score, r.id)
      n++
    }
    return n
  })
  const n = tx()
  console.log(`[db] v3 按指标族重算热度：${n}/${rows.length} 行`)
}

/**
 * v1 · 把采集侧写下的 UTC 时间统一成本地时间。
 *
 * 起因：collector 用 `toISOString()`（UTC），其余表用 `datetime('now','localtime')`（本地）。
 * SQLite 的 `datetime(x,'localtime')` 恰好把「无时区标记的输入」当 UTC 处理，
 * 正是我们需要的那次转换。
 *
 * 只匹配标准的 'YYYY-MM-DD HH:MM:SS' 形态 —— 异常字符串会被 datetime() 解析成 NULL，
 * 宁可不动，也不能把数据抹掉。
 */
function migrateToLocalTime() {
  const conversions = [
    ['hotspots', 'fetched_at'],
    ['hotspot_heat_log', 'fetched_at'],
    ['sources', 'last_fetched_at']
  ]

  const tx = db.transaction(() => {
    for (const [table, col] of conversions) {
      db.prepare(
        `UPDATE ${table} SET ${col} = datetime(${col}, 'localtime')
         WHERE ${col} IS NOT NULL AND ${col} LIKE '____-__-__ __:__:__'`
      ).run()
    }
    // 熔断时刻是短时状态，而且原本「按 UTC 写、按本地读」，口径已经无从分辨。
    // 直接作废比重算稳：进程重启后失败计数本来就从 0 开始，多熔断一轮的代价可以忽略。
    db.prepare(
      `UPDATE sources SET circuit_until = NULL,
         status = CASE WHEN status = 'circuit' THEN 'unknown' ELSE status END`
    ).run()
  })
  tx()
}

const HOTSPOTS_NEW_DDL = `
CREATE TABLE hotspots_new (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  platform      TEXT NOT NULL,
  source_key    TEXT,
  title         TEXT NOT NULL,
  title_hash    TEXT NOT NULL,
  url           TEXT,
  summary       TEXT,
  heat_raw      REAL NOT NULL DEFAULT 0,
  heat_norm     REAL NOT NULL DEFAULT 0,
  peak_heat     REAL NOT NULL DEFAULT 0,
  rank_no       INTEGER,
  first_seen_at TEXT,
  fetched_at    TEXT,
  UNIQUE(source_key, title_hash)
);`

/**
 * v2 · hotspots 去重键 (platform, title_hash) → (source_key, title_hash)。
 *
 * SQLite 改不了已有约束，只能按官方推荐的重建流程走：
 *   关外键 → 建新表 → 搬数据 → 删旧表 → 改名 → 开外键 → 校验
 *
 * 两个必须注意的点：
 *   1. 一定要先把 foreign_keys 关掉。hotspot_heat_log 的外键带了 ON DELETE CASCADE，
 *      在开启状态下 DROP TABLE hotspots 会把热度日志整表删光。
 *   2. 「删旧表」必须在「改名」之前。反过来的话 heat_log 的 REFERENCES 子句
 *      会被 SQLite 自动改写指向旧表，再 DROP 就永久失效了。
 */
function rebuildHotspotsUniqueKey() {
  const createSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'hotspots'").get()?.sql || ''
  // 新库建表时就是对的；这里 Detect 到已经是新结构，直接抬水位即可
  if (/UNIQUE\s*\(\s*source_key/i.test(createSql)) return

  const prevFk = db.pragma('foreign_keys', { simple: true })
  db.pragma('foreign_keys = off')
  try {
    const tx = db.transaction(() => {
      db.prepare('DROP TABLE IF EXISTS hotspots_new').run()
      db.exec(HOTSPOTS_NEW_DDL)
      db.exec(
        `INSERT INTO hotspots_new
           (id, platform, source_key, title, title_hash, url, summary, heat_raw, heat_norm, peak_heat, rank_no, first_seen_at, fetched_at)
         SELECT id, platform, source_key, title, title_hash, url, summary, heat_raw, heat_norm, peak_heat, rank_no, first_seen_at, fetched_at
         FROM hotspots`
      )
      db.exec('DROP TABLE hotspots')
      db.exec('ALTER TABLE hotspots_new RENAME TO hotspots')
    })
    tx()

    const broken = db.pragma('foreign_key_check')
    if (broken.length) {
      throw new Error(`重建 hotspots 后外键校验失败（${broken.length} 行），请从备份恢复`)
    }
  } finally {
    db.pragma(`foreign_keys = ${prevFk ? 'on' : 'off'}`)
  }
}

migrate()

export default db
