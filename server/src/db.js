import Database from 'better-sqlite3'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = path.resolve(__dirname, '../../data')

fs.mkdirSync(DATA_DIR, { recursive: true })

const db = new Database(path.join(DATA_DIR, 'content-hub.db'))
db.pragma('journal_mode = WAL')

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
  title         TEXT NOT NULL,
  title_hash    TEXT NOT NULL,
  url           TEXT,
  summary       TEXT,
  heat_raw      REAL NOT NULL DEFAULT 0,
  heat_norm     REAL NOT NULL DEFAULT 0,
  peak_heat     REAL NOT NULL DEFAULT 0,
  first_seen_at TEXT,
  fetched_at    TEXT,
  UNIQUE(platform, title_hash)
);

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
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS diagnoses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  model      TEXT,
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
}

migrate()

export default db
