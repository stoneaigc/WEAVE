<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const DEFAULT_PAGING = { page: 1, perPage: 10, total: 0, totalPages: 1, from: 0, to: 0 }

const items = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const platforms = ref([])
const keyword = ref('')
const expanded = ref(null)
const detail = ref({})
const toast = ref('')
const platformsMap = ref({})

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  try {
    const { data } = await api.getDrafts({ q: keyword.value, page, perPage })
    items.value = data.items
    paging.value = data.pagination
  } catch (e) {
    toast.value = e.message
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
  expanded.value = id
  if (!detail.value[id]) {
    const { data } = await api.getDraft(id)
    detail.value[id] = data
  }
}

async function ensureAdapt(id, platform) {
  try {
    await api.adaptDraft(id, platform)
    const { data } = await api.getDraft(id)
    detail.value[id] = data
    const row = items.value.find((x) => x.id === id)
    if (row) row.version_count = data.versions.length
    toast.value = '已适配'
  } catch (e) {
    toast.value = e.message
  }
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text)
    toast.value = `${label} 内容已复制，去平台粘贴即可`
  } catch {
    toast.value = '复制失败，请手动选中'
  }
}

async function markPublished(it) {
  try {
    await api.updateDraftStatus(it.id, 'published')
    it.status = 'published'
    toast.value = '已标记为已发布'
  } catch (e) {
    toast.value = e.message
  }
}

async function remove(it) {
  if (!confirm(`删除成稿「${it.title}」？`)) return
  await api.deleteDraft(it.id)
  if (expanded.value === it.id) expanded.value = null
  await load()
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
        placeholder="搜索成稿，回车"
        class="w-56 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
        @keyup.enter="load(1)"
      />
    </div>

    <div class="rounded-xl border border-line bg-white p-4">
      <p v-if="!items.length" class="py-8 text-center text-[13px] text-muted">
        还没有成稿。去选题池选一个，进成稿工作台写。
      </p>

      <ul v-else class="divide-y divide-line">
        <li v-for="it in items" :key="it.id" class="py-3">
          <div class="flex items-start gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-[13px] font-medium">{{ it.title }}</p>
              <p class="mt-0.5 text-[11px] text-muted">
                {{ it.word_count || 0 }} 字
                <span v-if="it.ai_generated"> · AI 生成（{{ it.model }}，{{ (it.cost_ms / 1000).toFixed(1) }}s）</span>
                <span v-else> · 手工</span>
                · 已适配 {{ it.version_count }}/{{ platforms.length }} 个平台
              </p>
            </div>
            <span
              class="shrink-0 rounded px-1.5 py-0.5 text-[11px]"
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
                class="rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
                @click="toggle(it.id)"
              >
                {{ expanded === it.id ? '收起' : '分发' }}
              </button>
              <button
                v-if="it.status !== 'published'"
                class="rounded border border-line px-2 py-1 text-[11px] hover:border-ok hover:text-ok"
                @click="markPublished(it)"
              >
                标已发
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[11px] hover:text-danger"
                @click="remove(it)"
              >
                删
              </button>
            </div>
          </div>

          <!-- 展开：各平台适配卡片 -->
          <div v-if="expanded === it.id && detail[it.id]" class="mt-3 grid gap-2 sm:grid-cols-2">
            <div
              v-for="p in platforms"
              :key="p.key"
              class="rounded-lg border border-line bg-bg p-3"
            >
              <div class="mb-1 flex items-center justify-between">
                <p class="text-[12px] font-medium">{{ p.label }}</p>
                <span class="text-[11px] text-muted">{{ p.note }}</span>
              </div>
              <template v-if="detail[it.id].versions.find((v) => v.platform === p.key)">
                <pre
                  class="max-h-28 overflow-auto whitespace-pre-wrap text-[11px] leading-relaxed text-ink"
                  >{{ detail[it.id].versions.find((v) => v.platform === p.key).body }}</pre
                >
                <button
                  class="mt-2 rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
                  @click="copyText(detail[it.id].versions.find((v) => v.platform === p.key).body, p.label)"
                >
                  复制{{ p.label }}文案
                </button>
              </template>
              <button
                v-else
                class="rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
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

    <p v-if="toast" class="mt-3 text-[12px] text-muted">{{ toast }}</p>
  </PageShell>
</template>
