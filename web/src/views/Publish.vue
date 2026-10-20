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

async function markPublished(it) {
  try {
    await api.updateDraftStatus(it.id, 'published')
    it.status = 'published'
    notify('已标记为已发布')
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function remove(it) {
  if (!confirm(`删除成稿「${it.title}」？`)) return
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
  await load()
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
              <button
                v-if="it.status !== 'published'"
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-ok hover:text-ok"
                @click="markPublished(it)"
              >
                标已发
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="exportBundle(it)"
              >
                导出 .md
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
                @click="remove(it)"
              >
                删
              </button>
            </div>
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

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
