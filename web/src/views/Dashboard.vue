<script setup>
import { ref, onMounted, computed } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const DEFAULT_PAGING = { page: 1, perPage: 20, total: 0, totalPages: 1, from: 0, to: 0 }

const stats = ref({ total: 0, platforms: 0, sources: 0, last_fetched_at: '' })
const byPlatform = ref([])
const items = ref([])
const rising = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const risingPaging = ref({ ...DEFAULT_PAGING })
const platform = ref('')
const keyword = ref('')
const sort = ref('norm')
const loading = ref(false)
const collecting = ref(false)
const toast = ref('')

const platformList = computed(() => byPlatform.value.map((p) => p.platform))

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  loading.value = true
  try {
    const { data } = await api.getHotspots({
      platform: platform.value,
      q: keyword.value,
      sort: sort.value,
      page,
      perPage
    })
    items.value = data.items
    paging.value = data.pagination
    stats.value = data.stats
    byPlatform.value = data.byPlatform
  } catch (e) {
    toast.value = `加载失败：${e.message}`
  } finally {
    loading.value = false
  }
}

async function loadRising(page = risingPaging.value.page, perPage = risingPaging.value.perPage) {
  try {
    const { data } = await api.getRising({ page, perPage })
    rising.value = data.items
    risingPaging.value = data.pagination
  } catch {
    rising.value = []
  }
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
  toast.value = '采集中…'
  try {
    const { data } = await api.collect()
    const ok = data.okCount ?? data.results?.filter((r) => r.ok).length ?? 0
    const total = data.total ?? data.results?.length ?? 0
    toast.value = `采集完成：${ok}/${total} 源成功，${data.itemCount ?? 0} 条`
    await Promise.all([load(1), loadRising(1)])
  } catch (e) {
    toast.value = `采集失败：${e.message}`
  } finally {
    collecting.value = false
  }
}

function pick(p) {
  platform.value = platform.value === p ? '' : p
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
    await api.createTopicFromHotspot(it.id)
    toast.value = `已转入选题池：${it.title.slice(0, 22)}`
  } catch (e) {
    toast.value = `转选题失败：${e.message}`
  }
}

/** 原值跨源差 5 个数量级，直接打出来没意义，做成人能读的量级 */
function humanHeat(v) {
  const n = Number(v) || 0
  if (n >= 1e8) return (n / 1e8).toFixed(1) + '亿'
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万'
  return String(n)
}

/** 百度这类源只给榜位：显示排名序比显示换算出来的假热度诚实 */
function rankLabel(it) {
  return it.rank_no ? `第 ${it.rank_no} 位` : humanHeat(it.heat_raw)
}

onMounted(async () => {
  await Promise.all([load(), loadRising()])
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
      </div>
      <div class="rounded-xl border border-line bg-white p-4">
        <p class="text-[12px] text-muted">覆盖平台 / 源</p>
        <p class="mt-1 text-[22px] font-semibold">{{ stats.platforms }} / {{ stats.sources }}</p>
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
          class="rounded-lg bg-brand px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
          :disabled="collecting"
          @click="collect"
        >
          {{ collecting ? '采集中' : '立即采集' }}
        </button>
      </div>
    </div>

    <div class="grid gap-4 lg:grid-cols-3">
      <!-- 热点流 -->
      <div class="lg:col-span-2 rounded-xl border border-line bg-white p-4">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <button
            class="rounded-lg border px-2.5 py-1 text-[12px]"
            :class="platform === '' ? 'border-brand text-brand' : 'border-line'"
            @click="pick('')"
          >
            全部
          </button>
          <button
            v-for="p in platformList"
            :key="p"
            class="rounded-lg border px-2.5 py-1 text-[12px]"
            :class="platform === p ? 'border-brand text-brand' : 'border-line'"
            @click="pick(p)"
          >
            {{ p }}
          </button>
        </div>

        <div class="mb-3 flex gap-2">
          <input
            v-model="keyword"
            placeholder="搜标题 / 摘要，回车"
            class="flex-1 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
            @keyup.enter="onSearch"
          />
          <select
            v-model="sort"
            class="rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none"
            @change="onSortChange"
          >
            <option value="norm">按归一热度</option>
            <option value="raw">按原始热度</option>
          </select>
        </div>

        <p v-if="!items.length && !loading" class="py-8 text-center text-[13px] text-muted">
          暂无数据，点右上角「立即采集」
        </p>
        <p v-if="loading" class="py-8 text-center text-[13px] text-muted">加载中…</p>

        <ul v-else class="divide-y divide-line">
          <li v-for="(it, i) in items" :key="it.id" class="flex items-start gap-3 py-2.5">
            <span class="mt-0.5 w-7 shrink-0 text-[12px] text-muted">
              {{ (paging.page - 1) * paging.perPage + i + 1 }}
            </span>
            <span class="mt-0.5 shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-[11px] text-brand">
              {{ it.platform }}
            </span>
            <div class="min-w-0 flex-1">
              <a
                v-if="it.url"
                :href="it.url"
                target="_blank"
                class="text-[13px] hover:text-brand"
                >{{ it.title }}</a
              >
              <span v-else class="text-[13px]">{{ it.title }}</span>
              <p v-if="it.summary" class="mt-0.5 truncate text-[11px] text-muted">{{ it.summary }}</p>
            </div>
            <div class="w-24 shrink-0 text-right">
              <div class="h-1.5 w-full overflow-hidden rounded bg-line">
                <div class="h-full bg-brand" :style="{ width: it.heat_norm + '%' }" />
              </div>
              <p
                class="mt-1 text-[11px] text-muted"
                :title="it.heat_kind === 'rank' ? '该源没有原生热度值，这里显示的是榜位排名序' : ''"
              >
                {{ it.heat_kind === 'rank' ? rankLabel(it) : humanHeat(it.heat_raw) }}
              </p>
            </div>
            <button
              class="shrink-0 rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
              @click="toTopic(it)"
            >
              转选题
            </button>
          </li>
        </ul>

        <Pagination :pagination="paging" @change="onPagingChange" />
      </div>

      <!-- 右栏 -->
      <div class="flex flex-col gap-4">
        <div class="rounded-xl border border-line bg-white p-4">
          <p class="mb-1 text-[13px] font-medium">飙升榜</p>
          <p class="mb-3 text-[11px] text-muted">对比本账号上一次采集的热度增幅</p>
          <p v-if="!rising.length" class="py-4 text-center text-[12px] text-muted">
            需要至少两轮采集才有对比基准
          </p>
          <ul v-else class="flex flex-col gap-2">
            <li v-for="r in rising" :key="r.id" class="flex items-center gap-2">
              <span class="shrink-0 rounded bg-warn/15 px-1.5 py-0.5 text-[11px] text-warn">
                +{{ r.rate.toFixed(0) }}%
              </span>
              <span class="truncate text-[12px]">{{ r.title }}</span>
            </li>
          </ul>
          <Pagination
            :pagination="risingPaging"
            :sizes="[5, 10, 20]"
            @change="onRisingPagingChange"
          />
        </div>

        <div class="rounded-xl border border-line bg-white p-4">
          <p class="mb-1 text-[13px] font-medium">为什么显示两个热度</p>
          <p class="text-[12px] leading-relaxed text-muted">
            抖音播放是千万级，澎湃点赞是百级，差 5 个数量级。直接按原值排，澎湃永远垫底、抖音永远霸榜。
            <br /><br />
            所以看板按<b class="text-ink">归一热度</b>（源内百分位 0–100）排，右侧小字才是原始值。
          </p>
        </div>
      </div>
    </div>

    <p v-if="toast" class="mt-3 text-[12px] text-muted">{{ toast }}</p>
  </PageShell>
</template>
