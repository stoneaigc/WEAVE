<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'
import { downloadVersionMarkdown, downloadBundleMarkdown } from '../utils/export.js'
import { useToast } from '../utils/toast.js'

const DEFAULT_PAGING = { page: 1, perPage: 10, total: 0, totalPages: 1, from: 0, to: 0 }

const { toast, notify } = useToast()

const items = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const platforms = ref([])
const keyword = ref('')
const expanded = ref(null)
const detail = ref({})
const detailLoading = ref(false)
const loading = ref(false)
const platformsMap = ref({})

/* ---------------- 发布台账 ---------------- */
const ledger = ref([])
const ledgerPaging = ref({ ...DEFAULT_PAGING })
const ledgerLoading = ref(false)
const stats = ref({ week: 0, month: 0, total: 0, byPlatform: [], daily: [] })
const platformLabels = ref({})
const filterPlatform = ref('')
const filterWay = ref('')
const ledgerKeyword = ref('')

/** 正在补记的成稿 id，以及那张小表单 */
const logging = ref(null)
const logForm = ref({ platform: '', published_at: '', url: '', note: '' })

function todayStr() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

async function loadStats() {
  try {
    stats.value = (await api.getPublishStats()).data
  } catch {
    /* 概览是锦上添花，取不到不能拖住整页 */
  }
}

async function loadLedger(page = ledgerPaging.value.page, perPage = ledgerPaging.value.perPage) {
  ledgerLoading.value = true
  try {
    const { data } = await api.getPublishes({
      platform: filterPlatform.value,
      way: filterWay.value,
      q: ledgerKeyword.value,
      page,
      perPage
    })
    ledger.value = data.items
    ledgerPaging.value = data.pagination
    platformLabels.value = data.platforms || {}
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    ledgerLoading.value = false
  }
}

function onLedgerPagingChange(p) {
  loadLedger(p.page, p.perPage)
}

/**
 * 「标已发」改成「记发布」：原来那个按钮只翻状态位，翻完还是查不出
 * 发在哪个平台、哪天发的。这里多问一句平台与日期，顺手就把台账记了。
 */
function openLog(it) {
  if (logging.value === it.id) {
    logging.value = null
    return
  }
  logging.value = it.id
  logForm.value = { platform: platforms.value[0]?.key || '', published_at: todayStr(), url: '', note: '' }
}

async function submitLog(it) {
  if (!logForm.value.platform) {
    notify('先选一个平台', 'error')
    return
  }
  try {
    await api.createPublish({
      draft_id: it.id,
      title: it.title,
      platform: logForm.value.platform,
      published_at: logForm.value.published_at,
      url: logForm.value.url,
      note: logForm.value.note
    })
    it.status = 'published'
    logging.value = null
    notify('已记入发布台账')
    await Promise.all([loadLedger(), loadStats()])
  } catch (e) {
    notify(`记录失败：${e.message}`, 'error')
  }
}

async function removeLog(row) {
  if (!confirm(`从台账里删掉「${row.title}」这条发布记录？成稿本身不受影响。`)) return
  try {
    await api.deletePublish(row.id)
    await Promise.all([loadLedger(), loadStats()])
    notify('已删除')
  } catch (e) {
    notify(`删除失败：${e.message}`, 'error')
  }
}

/* ---------------- 归档到飞书知识库 ---------------- */
const larkReady = ref(false)
const archiving = ref(false)

async function loadLark() {
  try {
    const { data } = await api.getLarkSettings()
    larkReady.value = Boolean(data.configured && data.targetReady)
  } catch {
    larkReady.value = false
  }
}

async function archiveToLark(it) {
  if (it.archive_url) {
    if (!confirm('这篇已经归档过了，再归一次会在飞书里新建一篇（旧的还在）。继续？')) return
  }
  archiving.value = true
  try {
    const r = it.archive_url
      ? await api.archiveDraftForce(it.id)
      : await api.archiveDraft(it.id)
    it.archive_url = r.data?.url || it.archive_url
    notify(r.message || '已归档到飞书')
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    archiving.value = false
  }
}

const wayLabel = (w) => ({ auto: '通道直发', manual: '手动补记' }[w] || w)
const pubStatusLabel = (s) => ({ success: '已发布', submitted: '已提交待审', failed: '失败' }[s] || s)

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  loading.value = true
  try {
    const { data } = await api.getDrafts({ q: keyword.value, page, perPage })
    items.value = data.items
    paging.value = data.pagination
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    loading.value = false
  }
}

function onPagingChange(p) {
  load(p.page, p.perPage)
}

async function toggle(id) {
  if (expanded.value === id) {
    expanded.value = null
    return
  }
  const prev = expanded.value
  expanded.value = id
  if (detail.value[id]) return
  detailLoading.value = true
  try {
    detail.value[id] = (await api.getDraft(id)).data
  } catch (e) {
    // 详情没拉到就把展开态回滚回上一个，否则会给用户一块空白且没有任何提示
    expanded.value = prev
    notify(`加载详情失败：${e.message}`, 'error')
  } finally {
    detailLoading.value = false
  }
}

async function ensureAdapt(id, platform) {
  try {
    await api.adaptDraft(id, platform)
    const { data } = await api.getDraft(id)
    detail.value[id] = data
    const row = items.value.find((x) => x.id === id)
    if (row) row.version_count = data.versions.length
    notify('已适配')
  } catch (e) {
    notify(e.message, 'error')
  }
}

/**
 * 复制即视为「准备发布」：FR-06 规则 3 要求复制动作把成稿置为待发布。
 * 只在草稿态自动置位，已发布的不回退。
 */
async function copyText(it, platform) {
  const v = detail.value[it.id]?.versions?.find((x) => x.platform === platform)
  const label = platformsMap.value[platform] || platform
  if (!v) return
  // try 只包剪贴板这一步：状态更新再失败也不能把「已复制」覆盖成「复制失败」
  try {
    await navigator.clipboard.writeText(v.body)
  } catch {
    notify('复制失败，请手动选中', 'error')
    return
  }
  notify(`${label} 内容已复制，去平台粘贴即可`)
  if (it.status === 'draft') {
    try {
      await api.updateDraftStatus(it.id, 'ready')
      it.status = 'ready'
    } catch (e) {
      notify(`${label} 内容已复制，但状态更新失败：${e.message}`, 'error')
    }
  }
}

function exportVersion(it, platform) {
  const v = detail.value[it.id]?.versions?.find((x) => x.platform === platform)
  if (!v) return
  downloadVersionMarkdown({
    title: it.title,
    platform,
    label: platformsMap.value[platform] || platform,
    body: v.body,
    tags: v.tags || []
  })
  notify(`${platformsMap.value[platform] || platform} 版已导出为 Markdown`)
}

async function ensureDetail(id) {
  if (!detail.value[id]) detail.value[id] = (await api.getDraft(id)).data
}

async function exportBundle(it) {
  await ensureDetail(it.id)
  const d = detail.value[it.id]
  if (!d) return
  downloadBundleMarkdown({
    title: it.title,
    body: d.body,
    versions: d.versions || [],
    platformMap: platformsMap.value
  })
  notify('已导出整篇（原文 + 各平台版）')
}

async function publish(it, platform) {
  try {
    const r = await api.publishDraft(it.id, platform)
    notify(r.message || '已发布')
    await load()
  } catch (e) {
    // 501 是「通道未开通」的正常返回，不是故障，提示要有区分
    notify(e.message, 'error')
  }
}

async function remove(it) {
  if (!confirm(`删除成稿「${it.title}」？会先放进回收站，30 天内可还原。`)) return
  try {
    await api.deleteDraft(it.id)
    if (expanded.value === it.id) expanded.value = null
    await load()
    notify('已删除')
  } catch (e) {
    // 删除失败必须说出来，否则用户以为删掉了，刷新才发现还在
    notify(`删除失败：${e.message}`, 'error')
  }
}

const statusLabel = (s) => ({ draft: '草稿', ready: '待发布', published: '已发布' }[s] || s)

onMounted(async () => {
  try {
    platforms.value = (await api.getPlatforms()).data.platforms
    platforms.value.forEach((p) => (platformsMap.value[p.key] = p.label))
  } catch {
    /* 平台清单是静态的，取不到也不影响 */
  }
  await Promise.all([load(), loadLedger(), loadStats(), loadLark()])
})
</script>

<template>
  <PageShell
    title="发布管理"
    desc="个人号没有开放发布接口，本屏是「适配 + 复制 + 记录」的手动分发台。"
    step="FR-05 / FR-06 · Step 7"
  >
    <div class="mb-4 flex items-center gap-2">
      <input
        v-model="keyword"
        aria-label="按标题搜索成稿"
        placeholder="搜索成稿，回车"
        class="w-56 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
        @keyup.enter="load(1)"
      />
    </div>

    <div class="rounded-xl border border-line bg-white p-4">
      <!-- 首屏要区分「在加载」和「确实没有」，否则空态会闪一下 -->
      <p v-if="!items.length && !loading" class="py-8 text-center text-[13px] text-muted">
        还没有成稿。去选题池选一个，进成稿工作台写。
      </p>
      <p v-if="loading" class="py-8 text-center text-[13px] text-muted">加载中…</p>

      <!-- v-else 会跟着最近的 loading 分支走，这里必须用 v-else-if 显式限定，否则空列表时也会渲染 ul -->
      <ul v-else-if="items.length" class="divide-y divide-line">
        <li v-for="it in items" :key="it.id" class="py-3">
          <div class="flex items-start gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-[13px] font-medium">{{ it.title }}</p>
              <p class="mt-0.5 text-[12px] text-muted">
                {{ it.word_count || 0 }} 字
                <span v-if="it.ai_generated"> · AI 生成（{{ it.model }}，{{ (it.cost_ms / 1000).toFixed(1) }}s）</span>
                <span v-else> · 手工</span>
                · 已适配 {{ it.version_count }}/{{ platforms.length }} 个平台
              </p>
            </div>
            <span
              class="shrink-0 rounded px-1.5 py-0.5 text-[12px]"
              :class="{
                'bg-line text-muted': it.status === 'draft',
                'bg-warn/15 text-warn': it.status === 'ready',
                'bg-ok/15 text-ok': it.status === 'published'
              }"
            >
              {{ statusLabel(it.status) }}
            </span>
            <div class="flex shrink-0 gap-1">
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="toggle(it.id)"
              >
                {{ expanded === it.id ? '收起' : '分发' }}
              </button>
              <!-- 已发布也留着这个按钮：同一篇发两个平台是常态，台账按次记 -->
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-ok hover:text-ok"
                @click="openLog(it)"
              >
                {{ logging === it.id ? '取消' : '记发布' }}
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="exportBundle(it)"
              >
                导出 .md
              </button>
              <!-- 归档只在配好飞书之后出现：没配就别摆一个点了必失败的按钮 -->
              <a
                v-if="it.archive_url && larkReady"
                :href="it.archive_url"
                target="_blank"
                rel="noopener"
                class="rounded border border-ok px-2 py-1 text-[12px] text-ok"
              >
                已归档
              </a>
              <button
                v-else-if="larkReady"
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
                :disabled="archiving"
                @click="archiveToLark(it)"
              >
                {{ archiving ? '归档中…' : '归档' }}
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
                @click="remove(it)"
              >
                删
              </button>
            </div>
          </div>

          <!-- 补记发布：只问最少的信息，平台与日期必填，链接备注随意 -->
          <div
            v-if="logging === it.id"
            class="mt-3 flex flex-wrap items-end gap-2 rounded-lg border border-ok/40 bg-ok/5 p-3"
          >
            <label class="text-[12px] text-muted">
              平台
              <select
                v-model="logForm.platform"
                aria-label="发布平台"
                class="ml-1 rounded border border-line bg-white px-2 py-1 text-[12px]"
              >
                <option v-for="p in platforms" :key="p.key" :value="p.key">{{ p.label }}</option>
              </select>
            </label>
            <label class="text-[12px] text-muted">
              日期
              <input
                v-model="logForm.published_at"
                type="date"
                aria-label="发布日期"
                class="ml-1 rounded border border-line bg-white px-2 py-1 text-[12px]"
              />
            </label>
            <label class="text-[12px] text-muted">
              链接
              <input
                v-model="logForm.url"
                aria-label="发布链接"
                placeholder="可选"
                class="ml-1 w-40 rounded border border-line bg-white px-2 py-1 text-[12px]"
              />
            </label>
            <label class="text-[12px] text-muted">
              备注
              <input
                v-model="logForm.note"
                aria-label="发布备注"
                placeholder="可选"
                class="ml-1 w-40 rounded border border-line bg-white px-2 py-1 text-[12px]"
              />
            </label>
            <button
              class="rounded border border-ok px-2 py-1 text-[12px] text-ok"
              @click="submitLog(it)"
            >
              记入台账
            </button>
          </div>

          <!-- 展开：各平台适配卡片 -->
          <p v-if="expanded === it.id && !detail[it.id] && detailLoading" class="mt-3 text-[12px] text-muted">
            加载详情中…
          </p>
          <div v-else-if="expanded === it.id && detail[it.id]" class="mt-3 grid gap-2 sm:grid-cols-2">
            <div
              v-for="p in platforms"
              :key="p.key"
              class="rounded-lg border border-line bg-bg p-3"
            >
              <div class="mb-1 flex items-start justify-between gap-2">
                <p class="text-[12px] font-medium">{{ p.label }}</p>
                <span class="text-[12px] text-muted">{{ p.note }}</span>
              </div>
              <p class="mb-1.5 text-[12px] text-muted">
                自动发布：{{ p.publish?.status === 'supported' ? '已接入' : '未开通（先复制手动发）' }}
              </p>
              <template v-if="detail[it.id].versions.find((v) => v.platform === p.key)">
                <pre
                  class="max-h-28 overflow-auto whitespace-pre-wrap text-[12px] leading-relaxed text-ink"
                  >{{ detail[it.id].versions.find((v) => v.platform === p.key).body }}</pre
                >
                <div class="mt-2 flex gap-1">
                  <button
                    class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                    @click="copyText(it, p.key)"
                  >
                    复制{{ p.label }}文案
                  </button>
                  <button
                    class="rounded border border-line px-2 py-1 text-[12px] hover:border-ok hover:text-ok"
                    @click="exportVersion(it, p.key)"
                  >
                    下载 .md
                  </button>
                  <!-- 自动发布通道尚未开放：口子先留着，接入后这里直接可用 -->
                  <button
                    v-if="p.publish?.status === 'supported'"
                    class="rounded border border-ok px-2 py-1 text-[12px] text-ok"
                    @click="publish(it, p.key)"
                  >
                    一键发布
                  </button>
                </div>
              </template>
              <button
                v-else
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="ensureAdapt(it.id, p.key)"
              >
                生成适配
              </button>
            </div>
          </div>
        </li>
      </ul>

      <Pagination :pagination="paging" @change="onPagingChange" />
    </div>

    <!-- 发布台账 -->
    <div class="mt-5 rounded-xl border border-line bg-white p-4">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <h2 class="text-[14px] font-semibold">发布台账</h2>
        <span class="text-[12px] text-muted">
          本周 {{ stats.week }} · 本月 {{ stats.month }} · 累计 {{ stats.total }}
        </span>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <select
            v-model="filterPlatform"
            aria-label="按平台筛选"
            class="rounded border border-line bg-white px-2 py-1 text-[12px]"
            @change="loadLedger(1)"
          >
            <option value="">全部平台</option>
            <option v-for="(label, key) in platformLabels" :key="key" :value="key">{{ label }}</option>
          </select>
          <select
            v-model="filterWay"
            aria-label="按发布方式筛选"
            class="rounded border border-line bg-white px-2 py-1 text-[12px]"
            @change="loadLedger(1)"
          >
            <option value="">全部方式</option>
            <option value="auto">通道直发</option>
            <option value="manual">手动补记</option>
          </select>
          <input
            v-model="ledgerKeyword"
            aria-label="搜索发布记录"
            placeholder="搜标题/链接/备注，回车"
            class="w-44 rounded border border-line px-2 py-1 text-[12px] outline-none focus:border-brand"
            @keyup.enter="loadLedger(1)"
          />
        </div>
      </div>

      <!-- 近 14 天节奏：纯 CSS 条，跟项目其余图表一致（不引图表库） -->
      <div v-if="stats.daily.length" class="mb-3 flex items-end gap-1">
        <div
          v-for="d in stats.daily"
          :key="d.day"
          class="w-4 rounded-t bg-brand/70"
          :style="{ height: Math.max(4, d.c * 14) + 'px' }"
          :title="`${d.day}：${d.c} 篇`"
        />
        <span class="ml-2 self-end text-[12px] text-muted">近 14 天</span>
      </div>

      <p v-if="!ledger.length && !ledgerLoading" class="py-6 text-center text-[12px] text-muted">
        还没有发布记录。上面每篇成稿点「记发布」就能补一笔。
      </p>
      <p v-if="ledgerLoading" class="py-6 text-center text-[12px] text-muted">加载中…</p>

      <ul v-else-if="ledger.length" class="divide-y divide-line">
        <li v-for="row in ledger" :key="row.id" class="flex items-center gap-3 py-2.5">
          <span class="w-24 shrink-0 text-[12px] text-muted">{{ row.published_at.slice(0, 10) }}</span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[13px]">{{ row.title }}</p>
            <p v-if="row.note" class="truncate text-[12px] text-muted">{{ row.note }}</p>
          </div>
          <span class="shrink-0 rounded bg-line px-1.5 py-0.5 text-[12px] text-ink">
            {{ row.platform_label }}
          </span>
          <span class="shrink-0 text-[12px] text-muted">{{ wayLabel(row.way) }}</span>
          <span
            class="shrink-0 text-[12px]"
            :class="row.status === 'failed' ? 'text-danger' : 'text-ok'"
          >
            {{ pubStatusLabel(row.status) }}
          </span>
          <a
            v-if="row.url"
            :href="row.url"
            target="_blank"
            rel="noopener"
            class="shrink-0 text-[12px] text-brand-ink hover:underline"
            >链接</a
          >
          <button
            class="shrink-0 rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
            @click="removeLog(row)"
          >
            删
          </button>
        </li>
      </ul>

      <Pagination :pagination="ledgerPaging" @change="onLedgerPagingChange" />
    </div>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
