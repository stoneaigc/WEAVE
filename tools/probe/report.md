# 数据源可行性探针报告（自动生成）

> ⚠️ 本文件由 `run.mjs` 自动生成，**重跑会覆盖**。
> 人工定档结论（源清单、砍掉的源、采集策略、指标变更）见 → [`结论-数据源定档.md`](./结论-数据源定档.md)。

- 测试时间：2026/10/15 23:54:53
- 方法：每源连测 3 次，间隔 2s，串行、不重试、超时 10s、统一桌面端 UA
- 合规：仅取标题 / 热度 / 链接，不抓取正文

## 结论总览

| 平台 | 源 | 判定 | 成功 | 条数 | 均耗时 | 备注 |
|------|----|------|------|------|--------|------|
| 百度 | 百度热搜（实时榜） | **PASS** | 3/3 | 51 | 57ms |  |
| B站 | B站全站排行榜 | **PASS** | 3/3 | 100 | 162ms |  |
| 头条 | 今日头条热榜 | **PASS** | 3/3 | 50 | 147ms |  |
| 抖音 | 抖音热搜榜（历史 web 接口） | **PASS** | 3/3 | 50 | 135ms |  |
| 澎湃 | 澎湃新闻热榜（侧栏接口） | **PASS** | 3/3 | 20 | 61ms |  |
| AIHOT | AI 热点榜（skill 通道 · aihot） | **PASS** | 3/3 | 10 | 72ms |  |
| AIHOT | AI 精选资讯流（skill 通道 · aihot） | **PASS** | 3/3 | 28 | 121ms |  |
| 微信 | 公众号文章检索（skill 通道 · 搜狗微信） | **PASS** | 3/3 | 10 | 511ms |  |

## 明细与样例

### 百度 · 百度热搜（实时榜）

- URL：`https://top.baidu.com/api/board?platform=wise&tab=realtime`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜123ms｜51 条
  - 第 2 次：HTTP 200｜27ms｜51 条
  - 第 3 次：HTTP 200｜22ms｜51 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| 总书记强调这个关键词 | 10000 |
| 地铁也抢健身房生意了 | 990 |
| 新郎新娘送完宾客后对视泪崩刷屏全网 | 980 |

### B站 · B站全站排行榜

- URL：`https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜209ms｜100 条
  - 第 2 次：HTTP 200｜140ms｜100 条
  - 第 3 次：HTTP 200｜138ms｜100 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| 苏联版“空中监狱”是什么？【神奇组织55】 | 2244397 |
| 能玩这游戏十年的人做什么都会成功的 | 2196206 |
| “轮回百世，嘴硬百世。” | 1742202 |

### 头条 · 今日头条热榜

- URL：`https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜181ms｜50 条
  - 第 2 次：HTTP 200｜147ms｜50 条
  - 第 3 次：HTTP 200｜114ms｜50 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| 11月1日起社保缴费有新变化 | 20680823 |
| 评论员：李嘉诚的时代远了 | 18712783 |
| 数字见证开放之路 | 16932026 |

### 抖音 · 抖音热搜榜（历史 web 接口）

- URL：`https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜154ms｜50 条
  - 第 2 次：HTTP 200｜118ms｜50 条
  - 第 3 次：HTTP 200｜132ms｜50 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| 抖音商城双11超级补贴来啦 | 12296885 |
| 当我拥有自己的ai播放器 | 11885170 |
| 第140届广交会开展 | 9428205 |

### 澎湃 · 澎湃新闻热榜（侧栏接口）

- URL：`https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜112ms｜20 条
  - 第 2 次：HTTP 200｜37ms｜20 条
  - 第 3 次：HTTP 200｜34ms｜20 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| 独家｜库克：首批苹果智能核心功能已在华获批，10月底推测试版 | 477 |
| 长实集团辟谣：绝无此事 | 1133 |
| “绿泡泡”对决“红果果”：微信杀入短剧市场，行业将迎来哪些新变化？ | 286 |

### AIHOT · AI 热点榜（skill 通道 · aihot）

- URL：`https://aihot.virxact.com/api/v1/hot-topics`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜176ms｜10 条
  - 第 2 次：HTTP 200｜22ms｜10 条
  - 第 3 次：HTTP 200｜18ms｜10 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| Google 发布 Gemini 4 Argon，仅付费用户可用 | 83 |
| OpenAI工程师涉装录音设备被捕 | 67 |
| Anthropic 自研 Scion 替换 git 并分享经验 | 38 |

### AIHOT · AI 精选资讯流（skill 通道 · aihot）

- URL：`https://aihot.virxact.com/api/v1/items?mode=selected&window=24h&limit=50`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜218ms｜28 条
  - 第 2 次：HTTP 200｜96ms｜28 条
  - 第 3 次：HTTP 200｜49ms｜28 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| Black Forest Labs 发布开源文生图模型 FLUX 3 Image Klein（5.6B） | 77 |
| Black Forest Labs FLUX.3 Image Klein 登陆 Diffusers，支持边界框布局控制 | 76 |
| 可灵 Kling 4.0 正式全量开放，新增 MCP 和 CLI 接入 | 72 |

### 微信 · 公众号文章检索（skill 通道 · 搜狗微信）

- URL：`skill:C:/Users/1/.workbuddy/skills/wechat-article-search/scripts/search_wechat.js`
- 判定：**PASS**（3/3 成功）
  - 第 1 次：HTTP 200｜566ms｜10 条
  - 第 2 次：HTTP 200｜475ms｜10 条
  - 第 3 次：HTTP 200｜491ms｜10 条
- 样例数据：

| 标题 | 热度 |
|------|------|
| AI Capex从“投多少”&rarr;“能否赚回来” | 100 |
| AI女团偶像怀孕退团是什么意思? | 95 |
| AI零基础学习系列 | 90 |

## 下一步建议

- PASS 8 个：百度、B站、头条、抖音、澎湃、AIHOT、AIHOT、微信
- DEGRADED 0 个：无
- 按规划分叉：≥4 PASS → 直接 4–6 源；2–3 PASS → 只上 PASS 源；≤1 PASS → 主入口改手动粘贴
