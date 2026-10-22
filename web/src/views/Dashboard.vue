<script setup>
import { ref, onMounted, computed } from 'vue'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import { safeUrl } from '../utils/url.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const DEFAULT_PAGING = { page: 1, perPage: 20, total: 0, totalPages: 1, from: 0, to: 0 }
/**
 * 飙升榜在 1/3 宽的右栏里：太短不够看，太长就是一面灰字墙。
 * 10 条配极简翻页，整块高度不到左栏的一半，不会和左栏抢视线。
 */
const RISING_PER_PAGE = 10
const { toast, notify } = useToast()

/**
 * 并发守卫：翻页/筛选会连发请求，响应不一定按序回来。
 * 只认最后一次发起的那一个，其余直接丢弃，否则列表内容会和当前页码对不上。
 */
let loadSeq = 0

// 时间范围对应后端新增的 window 参数：''=后端缺省，数字=最近 N 小时，'all'=不限
const WINDOWS = [
  { key: '24', label: '最近 24 小时' },
  { key: '6', label: '最近 6 小时' },
  { key: 'all', label: '全部' }
]
const win = ref('24')
const winExplicit = ref(false)
const windowInfo = ref(null)

const stats = ref({ total: 0, platforms: 0, sources: 0, last_fetched_at: '' })
// 全局概览数（跨表，不跟随热点筛选）——和 stats 分开，否则筛了平台会以为自己本周没发文
const overview = ref({ today_new: 0, topics_pending: 0, topics_open: 0, drafts_open: 0, week_published: 0 })
const daily = ref(null)
const dailyOpen = ref(false)
const dailyLoading = ref(false)
const byPlatform = ref([])
const items = ref([])
const rising = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const risingPaging = ref({ ...DEFAULT_PAGING, perPage: RISING_PER_PAGE })
const platform = ref('')
const keyword = ref('')
const sort = ref('norm')
const loading = ref(false)
const collecting = ref(false)

// 后端返回的 window 口径回显，让用户知道自己看到的是哪一段
const windowLabel = computed(() => {
  const w = windowInfo.value
  if (!w) return ''
  return w.all ? '全部时间' : `最近 ${w.hours} 小时`
})

const platformList = computed(() => byPlatform.value.map((p) => p.platform))

/*
 * 「覆盖平台 / 源」原来打成 6 / 7，那个斜杠天然会被读成「七个里缺一个」，
 * 但左边是平台数、右边是源数，是两个维度（AIHOT 两个源同属一个平台）。
 * 所以改成带单位的写法，并只在真有源没出数时才把名单报出来。
 */
const missingSources = computed(() => stats.value.missing_sources || [])
const missingLabel = computed(() => missingSources.value.map((s) => s.name || s.key).join('、'))
const missingTip = computed(() =>
  missingSources.value.length
    ? `${missingSources.value.length} 个源在${windowLabel.value || '当前窗口'}内没采到数据，可去「数据源」页看采集状态`
    : ''
)

/**
 * 排序项跟着筛选状态走。
 *
 * 「按原始值」只在锁定了单一平台时才给：跨源时它毫无意义——
 * 抖音的 heat_raw 是真实播放量（千万级），百度的 heat_raw 是拿榜位反推出来的假值，
 * 混在一起排等于拿两个世界的数字比大小，又和右栏那句「为什么要归一化」自相矛盾。
 * 没锁平台时用「按最新采集」补位，保证下拉里始终有两个以上可选项，不出现只有一个选项的假下拉。
 */
/**
 * 筛选态的两个要求：
 * 1. 不能只靠颜色 conveys 状态——选中项是「实心填充」，未选中是「描边」，
 *    灰度打印或色觉障碍下靠明度差也能分辨，同时补了 aria-pressed 给读屏。
 * 2. 选中项的白字必须压在 --color-brand-ink 上（4.97:1）。
 *    原本用的浅品牌红 #e2533b 配白字只有 3.79:1，达不到 AA。
 */
const chipOn = 'border-brand-ink bg-brand-ink font-medium text-white'
const chipOff = 'border-line text-muted hover:border-brand-ink hover:text-brand-ink'

const sortOptions = computed(() => {
  const list = [
    { value: 'norm', label: '按归一热度' },
    { value: 'recent', label: '按最新采集' }
  ]
  if (platform.value) list.push({ value: 'raw', label: '按本源原始值' })
  return list
})

/** 首次加载不传 window，用后端缺省口径；用户手动切换后才显式传值 */
const windowParam = () => (winExplicit.value ? win.value : undefined)

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  const seq = ++loadSeq
  loading.value = true
  try {
    const { data } = await api.getHotspots({
      platform: platform.value,
      q: keyword.value,
      sort: sort.value,
      page,
      perPage,
      window: windowParam()
    })
    if (seq !== loadSeq) return
    items.value = data.items
    paging.value = data.pagination
    stats.value = data.stats
    byPlatform.value = data.byPlatform
    overview.value = data.overview || overview.value
    windowInfo.value = data.window || null
  } catch (e) {
    if (seq !== loadSeq) return
    notify(`加载失败：${e.message}`, 'error')
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

/**
 * AI 日报单独拉，不并进 load()。
 * 它跟热点列表的筛选条件无关，且一天才变一次 ——
 * 跟着翻页一起重拉，等于每翻一页就多打一次接口。
 */
async function loadDaily() {
  dailyLoading.value = true
  try {
    // 后端包了一层 { report }，没有日报时 report 是 null
    daily.value = (await api.getDaily()).data?.report || null
  } catch {
    daily.value = null // 没有日报不是错误，静默不显示这块即可
  } finally {
    dailyLoading.value = false
  }
}

async function loadRising(page = risingPaging.value.page, perPage = risingPaging.value.perPage) {
  try {
    const { data } = await api.getRising({ page, perPage, window: windowParam() })
    rising.value = data.items
    risingPaging.value = data.pagination
  } catch (e) {
    rising.value = []
    // 原来这里是静默吞错，飙升榜会莫名空白且没有任何提示
    notify(`飙升榜加载失败：${e.message}`, 'error')
  }
}

function setWindow(key) {
  win.value = key
  winExplicit.value = true
  load(1)
  loadRising(1)
}

/** 换筛选条件时必须回到第 1 页，否则会停在一个已经不存在的页码上看到空列表 */
function onPagingChange(p) {
  load(p.page, p.perPage)
}
function onRisingPagingChange(p) {
  loadRising(p.page, p.perPage)
}

async function collect() {
  collecting.value = true
  notify('采集中…')
  try {
    const { data } = await api.collect()
    const ok = data.okCount ?? data.results?.filter((r) => r.ok).length ?? 0
    const total = data.total ?? data.results?.length ?? 0
    notify(`采集完成：${ok}/${total} 源成功，${data.itemCount ?? 0} 条`)
    await Promise.all([load(1), loadRising(1)])
  } catch (e) {
    notify(`采集失败：${e.message}`, 'error')
  } finally {
    collecting.value = false
  }
}

function pick(p) {
  platform.value = platform.value === p ? '' : p
  // 回到「全部」后原始值排序失效，直接改回去并说明原因，不默默留一个自相矛盾的状态
  if (!platform.value && sort.value === 'raw') {
    sort.value = 'norm'
    notify('已切回全部：原始值不能跨源比较，排序切回归一热度')
  }
  load(1)
}

function onSearch() {
  load(1)
}
function onSortChange() {
  load(1)
}

/** 看板 → 选题池，这是双引擎里生产侧的入口 */
async function toTopic(it) {
  try {
    const { data } = await api.createTopicFromHotspot(it.id)
    // 后端对同一个热点有防重，重复点会回 duplicated，这里要说清楚是「已经在池子里」而不是「失败了」
    notify(data?.duplicated ? `已在选题池中：${it.title.slice(0, 22)}` : `已转入选题池：${it.title.slice(0, 22)}`)
  } catch (e) {
    notify(`转选题失败：${e.message}`, 'error')
  }
}

/** 原值跨源差 5 个数量级，直接打出来没意义，做成人能读的量级 */
function humanHeat(v) {
  const n = Number(v) || 0
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿'
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万'
  return String(n)
}

/**
 * 百度这类源只给榜位：显示排名序比显示换算出来的假热度诚实。
 * 名次为空说明这一轮它已经下榜了——此时更不能退回 heat_raw，
 * 那个数是拿榜位反推出来的，本来就是个假值。
 */
function rankLabel(it) {
  return it.rank_no ? `第 ${it.rank_no} 位` : '已下榜'
}

onMounted(async () => {
  await Promise.all([load(), loadRising(), loadDaily()])
})
</script>

<template>
  <PageShell
    title="热点看板"
    desc="7 个定档源每 60 分钟采一轮，按归一化热度排序，跨源可比。"
    step="FR-01 / FR-02 · Step 4"
  >
    <!-- 指标条 -->
    <div class="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="rounded-xl border border-line bg-white p-4">
        <p class="text-[12px] text-muted">热点总量</p>
        <p class="mt-1 text-[22px] font-semibold">{{ stats.total }}</p>
        <!-- 后端回传的口径照实显示，避免用户以为看的是全量 -->
        <p v-if="windowLabel" class="mt-0.5 text-[12px] text-muted">口径：{{ windowLabel }}内刷新过</p>
      </div>
      <div class="rounded-xl border border-line bg-white p-4">
        <p class="text-[12px] text-muted">覆盖平台 / 源</p>
        <!-- 带单位而不是裸分数：6 / 7 会被读成「七个里缺一个」，其实是两个维度 -->
        <p class="mt-1 text-[22px] font-semibold">
          {{ stats.platforms }}<span class="ml-0.5 text-[12px] font-normal text-muted">平台</span>
          <span class="mx-1 text-[15px] font-normal text-line">·</span>
          {{ stats.sources }}<span class="ml-0.5 text-[12px] font-normal text-muted">源</span>
        </p>
        <!-- 只在真有源没出数时才提示；全出数时不说话，免得让人对着数字猜 -->
        <p
          v-if="missingSources.length"
          class="mt-0.5 truncate text-[12px] text-warn"
          :title="missingTip"
        >
          {{ missingSources.length }} 个源未出数：{{ missingLabel }}
        </p>
        <p v-else-if="stats.sources" class="mt-0.5 text-[12px] text-muted">全部源已出数</p>
      </div>
      <div class="rounded-xl border border-line bg-white p-4">
        <p class="text-[12px] text-muted">上次采集</p>
        <p class="mt-1 text-[13px] font-medium">{{ stats.last_fetched_at || '—' }}</p>
      </div>
      <div class="flex items-center justify-between rounded-xl border border-line bg-white p-4">
        <div>
          <p class="text-[12px] text-muted">手动采集</p>
          <p class="mt-1 text-[13px] font-medium">约 1 秒完成</p>
        </div>
        <button
          class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
          :disabled="collecting"
          @click="collect"
        >
          {{ collecting ? '采集中' : '立即采集' }}
        </button>
      </div>
    </div>

    <!-- 第二排：跨表的进度数。PRD 的「周产出 / 发布转化」取的就是这几个 -->
    <div class="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div class="rounded-xl border border-line bg-canvas p-4">
        <p class="text-[12px] text-muted">今日新增热点</p>
        <p class="mt-1 text-[22px] font-semibold">{{ overview.today_new }}</p>
        <p class="mt-0.5 text-[12px] text-muted">今日首次进榜</p>
      </div>
      <div class="rounded-xl border border-line bg-canvas p-4">
        <p class="text-[12px] text-muted">在做选题</p>
        <p class="mt-1 text-[22px] font-semibold">{{ overview.topics_open }}</p>
        <p class="mt-0.5 text-[12px] text-muted">待定 {{ overview.topics_pending }} 条</p>
      </div>
      <div class="rounded-xl border border-line bg-canvas p-4">
        <p class="text-[12px] text-muted">待发成稿</p>
        <p class="mt-1 text-[22px] font-semibold">{{ overview.drafts_open }}</p>
        <p class="mt-0.5 text-[12px] text-muted">草稿 + 已就绪</p>
      </div>
      <div class="rounded-xl border border-line bg-canvas p-4">
        <p class="text-[12px] text-muted">本周已发布</p>
        <p class="mt-1 text-[22px] font-semibold">{{ overview.week_published }}</p>
        <p class="mt-0.5 text-[12px] text-muted">周一至今</p>
      </div>
    </div>

    <!-- AI 日报：采集了却没入口看，等于白跑 -->
    <div v-if="daily" class="mb-4 rounded-xl border border-line bg-white p-4">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="text-[12px] text-muted">AI 日报 · {{ daily.date }}</p>
          <p class="mt-0.5 text-[14px] font-medium">{{ daily.lead_title || '暂无头条' }}</p>
          <p v-if="daily.lead_paragraph" class="mt-1 text-[13px] leading-relaxed text-muted">
            {{ daily.lead_paragraph }}
          </p>
        </div>
        <button class="shrink-0 text-[12px] text-brand-ink hover:underline" @click="dailyOpen = !dailyOpen">
          {{ dailyOpen ? '收起' : `展开 ${daily.sections.length} 个分类` }}
        </button>
      </div>

      <div v-if="dailyOpen" class="mt-3 border-t border-line pt-3">
        <div v-for="s in daily.sections" :key="s.label" class="mb-3 last:mb-0">
          <p class="text-[12px] font-medium text-muted">{{ s.label }}</p>
          <ul class="mt-1 flex flex-col gap-1">
            <li v-for="it in s.items" :key="it.title" class="text-[13px] leading-snug">
              <a v-if="it.url" :href="safeUrl(it.url)" target="_blank" rel="noopener" class="hover:text-brand-ink">
                {{ it.title }}
              </a>
              <span v-else>{{ it.title }}</span>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <div class="grid gap-4 lg:grid-cols-3">
      <!-- 热点流 -->
      <div class="lg:col-span-2 rounded-xl border border-line bg-white p-4">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <span class="text-[12px] text-muted">时间范围</span>
          <button
            v-for="w in WINDOWS"
            :key="w.key"
            class="rounded-lg border px-2.5 py-1 text-[12px]"
            :class="win === w.key ? chipOn : chipOff"
            :aria-pressed="win === w.key"
            @click="setWindow(w.key)"
          >
            {{ w.label }}
          </button>
        </div>

        <div class="mb-3 flex flex-wrap items-center gap-2">
          <span class="text-[12px] text-muted">平台</span>
          <button
            class="rounded-lg border px-2.5 py-1 text-[12px]"
            :class="platform === '' ? chipOn : chipOff"
            :aria-pressed="platform === ''"
            @click="pick('')"
          >
            全部
          </button>
          <button
            v-for="p in platformList"
            :key="p"
            class="rounded-lg border px-2.5 py-1 text-[12px]"
            :class="platform === p ? chipOn : chipOff"
            :aria-pressed="platform === p"
            @click="pick(p)"
          >
            {{ p }}
          </button>
        </div>

        <div class="mb-3 flex gap-2">
          <input
            v-model="keyword"
            placeholder="搜标题 / 摘要，回车"
            aria-label="按标题或摘要搜索热点"
            class="flex-1 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand-ink"
            @keyup.enter="onSearch"
          />
          <select
            v-model="sort"
            aria-label="列表排序方式"
            class="rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none focus:border-brand-ink"
            @change="onSortChange"
          >
            <option v-for="o in sortOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>

        <!-- 顶部翻页：列表一屏放不下 20 条，翻页不该只有底部一个入口 -->
        <Pagination :pagination="paging" compact :busy="loading" @change="onPagingChange" />

        <!--
          三态互斥：首次加载还没有任何数据才显示「加载中」，
          一旦有数据（哪怕正在翻下一页）就继续渲染旧列表——只是变暗。
          之前 loading 时整块 <ul> 被卸载，卡片从 ~1400px 塌到 ~60px，
          滚动容器被强制回顶，用户点完下一页就被弹飞。
        -->
        <p v-if="!items.length && loading" class="py-8 text-center text-[13px] text-muted">
          加载中…
        </p>
        <p v-else-if="!items.length" class="py-8 text-center text-[13px] text-muted">
          暂无数据，点右上角「立即采集」
        </p>

        <ul
          v-else
          class="divide-y divide-line transition-opacity duration-150"
          :class="loading ? 'opacity-40' : 'opacity-100'"
        >
          <!--
            行内序号去掉了：列表本身就是按热度排的，热度条已经表达了相对高低，
            再加一个序号占一列，和百度那条「第 N 位」并列时就成了三个打架的数字。
            hover 底色只是给密集列表一个扫读落点，光标保持 default——整行不可点，
            给 pointer 是在骗用户可以点。

            垂直用 items-center 而不是 items-start：右侧是「条 + 数字」两行，
            按 top 对齐会比左侧单行标题多探出 8px，整列看起来就毛毛躁躁。
          -->
          <li
            v-for="it in items"
            :key="it.id"
            class="flex items-center gap-3 py-2.5 transition-colors hover:bg-canvas"
          >
            <span class="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-[12px] text-brand-ink">
              {{ it.platform }}
            </span>
            <div class="min-w-0 flex-1">
              <!-- 抓取来的 URL 可能是 javascript: 伪协议，非 http/https 一律降级成纯文本 -->
              <a
                v-if="safeUrl(it.url)"
                :href="safeUrl(it.url)"
                target="_blank"
                rel="noopener"
                class="text-[13px] hover:text-brand-ink"
                >{{ it.title }}</a
              >
              <span v-else class="text-[13px]">{{ it.title }}</span>
              <p v-if="it.summary" class="mt-0.5 truncate text-[12px] text-muted">{{ it.summary }}</p>
            </div>
            <!--
              条与数字必须同一行。原来是「条在上、数字在下」两行块，
              行垂直居中后 6px 的条被推到标题上沿，看着像属于上一行；
              改成顶对齐又会让块比单行标题多探出 8px，整列毛毛躁躁。
              并排之后整行只有一条基线，没有这个问题。
              数字定宽（tabular-nums + w-14），条的宽度才不会随「1209.6万 / 第 1 位」抖动。
            -->
            <div class="flex w-28 shrink-0 items-center gap-1.5">
              <div class="h-1.5 flex-1 overflow-hidden rounded bg-line">
                <div class="h-full bg-brand" :style="{ width: it.heat_norm + '%' }" />
              </div>
              <span
                class="w-14 shrink-0 text-right text-[12px] tabular-nums text-muted"
                :title="it.heat_kind === 'rank' ? '该源没有原生热度值，这里显示的是榜位排名序' : ''"
              >
                {{ it.heat_kind === 'rank' ? rankLabel(it) : humanHeat(it.heat_raw) }}
              </span>
            </div>
            <!--
              20 行 20 个描边按钮会连成一条竖线，把列表压成表格。
              平时只留浅色文字，指到哪行哪行的按钮才显形。
            -->
            <button
              class="shrink-0 rounded border border-transparent px-2 py-1 text-[12px] text-muted transition-colors hover:border-line hover:text-brand-ink"
              @click="toTopic(it)"
            >
              转选题
            </button>
          </li>
        </ul>

        <Pagination :pagination="paging" :busy="loading" @change="onPagingChange" />
      </div>

      <!-- 右栏 -->
      <div class="flex flex-col gap-4">
        <div class="rounded-xl border border-line bg-white p-4">
          <p class="mb-1 text-[13px] font-medium">飙升榜</p>
          <p class="mb-3 text-[12px] text-muted">对比本账号上一次采集的热度增幅</p>
          <p v-if="!rising.length" class="py-4 text-center text-[12px] text-muted">
            需要至少两轮采集才有对比基准
          </p>
          <ul v-else class="flex flex-col gap-1.5">
            <!--
              百分比原来是个带底色的胶囊，宽度随位数变（+9% 与 +1596% 差一倍多），
              下面的标题就跟着忽左忽右。换成定宽右对齐的数字后，标题左边缘是一条直线。
            -->
            <li v-for="r in rising" :key="r.id" class="flex items-center gap-2">
              <span class="w-12 shrink-0 text-right text-[12px] tabular-nums text-warn">
                +{{ r.rate.toFixed(0) }}%
              </span>
              <span class="truncate text-[12px]">{{ r.title }}</span>
            </li>
          </ul>
          <Pagination :pagination="risingPaging" mini :busy="loading" @change="onRisingPagingChange" />
        </div>

        <!--
          口径说明是看完一次就不用再看的东西，没理由长期占着右栏一整块。
          用原生 details/summary：默认收起，键盘和读屏都自带支持，不用自己造开关状态。
        -->
        <details class="group rounded-xl border border-line bg-white p-4 open:bg-white">
          <summary
            class="flex cursor-pointer list-none items-center justify-between text-[13px] font-medium [&::-webkit-details-marker]:hidden"
          >
            <span>为什么有两个热度</span>
            <span class="text-muted transition-transform group-open:rotate-90">›</span>
          </summary>
          <p class="mt-2 text-[12px] leading-relaxed text-muted">
            抖音给的是播放量（千万级），澎湃给的是互动数（百级），百度干脆只给榜位——三个单位互不相干，直接比大小没有意义。
            <br /><br />
            所以先把源按口径分成三类<b class="text-ink">指标族</b>：播放 / 阅读量、互动数、排行榜位。
            各族内部用固定锚点做对数标定再乘族权重，得到<b class="text-ink">归一热度</b> 0–100，跨源可比、跨轮可比。
            右侧小字才是该源自己的原始值。
            <br /><br />
            锁定单个平台后才能按原始值排序；跨源时那个选项不会出现。
          </p>
        </details>
      </div>
    </div>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
