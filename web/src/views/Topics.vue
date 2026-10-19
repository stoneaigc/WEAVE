<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const router = useRouter()

const STATUS = {
  pending: { label: '待定', next: 'selected', nextLabel: '采用' },
  selected: { label: '已选', next: 'drafting', nextLabel: '开始写' },
  drafting: { label: '成稿中', next: 'done', nextLabel: '标完成' },
  done: { label: '已完成', next: '', nextLabel: '' },
  discarded: { label: '已放弃', next: 'pending', nextLabel: '恢复' }
}
const TABS = [{ key: '', label: '全部' }, ...Object.entries(STATUS).map(([k, v]) => ({ key: k, label: v.label }))]
const ORIGINS = [
  { key: '', label: '全部来源' },
  { key: 'hot', label: '来自热点' },
  { key: 'manual', label: '手工录入' },
  { key: 'monitor', label: '来自诊断' }
]

const DEFAULT_PAGING = { page: 1, perPage: 20, total: 0, totalPages: 1, from: 0, to: 0 }

const items = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const counts = ref({ all: 0, pending: 0, selected: 0, drafting: 0, done: 0, discarded: 0 })
const status = ref('')
const origin = ref('')
const keyword = ref('')
const loading = ref(false)
const toast = ref('')

const creating = ref(false)
const newTopic = ref({ title: '', note: '', platform: '' })

const suggesting = ref(false)
const suggestions = ref([])
const suggestErr = ref('')

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  loading.value = true
  try {
    const { data } = await api.getTopics({
      status: status.value,
      origin: origin.value,
      q: keyword.value,
      page,
      perPage
    })
    items.value = data.items
    paging.value = data.pagination
    counts.value = data.counts
  } catch (e) {
    toast.value = `加载失败：${e.message}`
  } finally {
    loading.value = false
  }
}

function onPagingChange(p) {
  load(p.page, p.perPage)
}
function setStatus(k) {
  status.value = k
  load(1)
}
function onOriginChange() {
  load(1)
}

async function move(it, target) {
  try {
    await api.updateTopicStatus(it.id, target)
    await load()
  } catch (e) {
    toast.value = e.message
  }
}

async function remove(it) {
  if (!confirm(`删除选题「${it.title}」？`)) return
  try {
    await api.deleteTopic(it.id)
    await load()
  } catch (e) {
    toast.value = e.message
  }
}

async function submitNew() {
  if (!newTopic.value.title.trim()) return
  try {
    await api.createTopic({
      title: newTopic.value.title.trim(),
      note: newTopic.value.note.trim(),
      platform: newTopic.value.platform.trim()
    })
    newTopic.value = { title: '', note: '', platform: '' }
    creating.value = false
    await load(1)
  } catch (e) {
    toast.value = e.message
  }
}

async function aiSuggest() {
  suggesting.value = true
  suggestErr.value = ''
  try {
    const { data } = await api.aiSuggestTopics(30)
    suggestions.value = data.items.map((x) => ({ ...x, checked: true }))
  } catch (e) {
    suggestErr.value = e.message
  } finally {
    suggesting.value = false
  }
}

async function adopt() {
  const picked = suggestions.value.filter((s) => s.checked)
  if (!picked.length) return
  try {
    await api.adoptSuggestions(picked)
    suggestions.value = []
    await load(1)
  } catch (e) {
    toast.value = e.message
  }
}

function toWorkspace(it) {
  router.push(`/workspace?topic=${it.id}`)
}

const originTag = (it) => (it.from_monitor ? '诊断' : it.from_hot ? '热点' : '手工')

onMounted(() => load())
</script>

<template>
  <PageShell
    title="选题池"
    desc="热点一键转入、AI 建议选题、状态流转到成稿。条目标题双击可直接去写。"
    step="FR-03 / FR-08 · Step 5"
  >
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <button
        v-for="t in TABS"
        :key="t.key"
        class="rounded-lg border px-2.5 py-1 text-[12px]"
        :class="status === t.key ? 'border-brand text-brand' : 'border-line'"
        @click="setStatus(t.key)"
      >
        {{ t.label }}<span class="ml-1 text-muted">{{ t.key ? counts[t.key] : counts.all }}</span>
      </button>

      <div class="ml-auto flex items-center gap-2">
        <select
          v-model="origin"
          class="rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none"
          @change="onOriginChange"
        >
          <option v-for="o in ORIGINS" :key="o.key" :value="o.key">{{ o.label }}</option>
        </select>
        <input
          v-model="keyword"
          placeholder="搜索选题"
          class="w-40 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          @keyup.enter="load(1)"
        />
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="creating = true">
          + 手工录入
        </button>
        <button
          class="rounded-lg bg-brand px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
          :disabled="suggesting"
          @click="aiSuggest"
        >
          {{ suggesting ? '思考中…' : 'AI 选题建议' }}
        </button>
      </div>
    </div>

    <!-- AI 建议 -->
    <div v-if="suggestions.length" class="mb-4 rounded-xl border border-brand/40 bg-brand/5 p-4">
      <p class="mb-2 text-[13px] font-medium">AI 给了 {{ suggestions.length }} 个角度，勾选后收录</p>
      <label v-for="(s, i) in suggestions" :key="i" class="flex items-start gap-2 py-1.5 text-[13px]">
        <input v-model="s.checked" type="checkbox" class="mt-1" />
        <div class="min-w-0">
          <p class="font-medium">{{ s.title }}</p>
          <p class="text-[12px] text-muted">{{ s.angle }}</p>
        </div>
      </label>
      <div class="mt-2 flex gap-2">
        <button class="rounded-lg bg-brand px-3 py-1.5 text-[12px] text-white" @click="adopt">
          收录所选
        </button>
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="suggestions = []">
          取消
        </button>
      </div>
    </div>
    <p v-if="suggestErr" class="mb-3 text-[12px] text-danger">{{ suggestErr }}</p>

    <!-- 新建 -->
    <div v-if="creating" class="mb-4 rounded-xl border border-line bg-white p-4">
      <input
        v-model="newTopic.title"
        placeholder="选题标题"
        class="mb-2 w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
      />
      <input
        v-model="newTopic.note"
        placeholder="切入角度 / 备注（选填）"
        class="mb-2 w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
      />
      <div class="flex gap-2">
        <button class="rounded-lg bg-brand px-3 py-1.5 text-[12px] text-white" @click="submitNew">
          加入选题池
        </button>
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="creating = false">
          取消
        </button>
      </div>
    </div>

    <div class="rounded-xl border border-line bg-white p-4">
      <p v-if="!items.length && !loading" class="py-8 text-center text-[13px] text-muted">
        选题池是空的。去热点看板点「转选题」，或让 AI 给几个角度。
      </p>
      <p v-if="loading" class="py-8 text-center text-[13px] text-muted">加载中…</p>

      <ul v-else class="divide-y divide-line">
        <li v-for="it in items" :key="it.id" class="flex items-start gap-3 py-3">
          <span class="mt-0.5 w-10 shrink-0 text-[11px] text-muted">{{ originTag(it) }}</span>
          <div class="min-w-0 flex-1">
            <p class="cursor-pointer text-[13px] font-medium" @dblclick="toWorkspace(it)">
              {{ it.title }}
            </p>
            <p v-if="it.note || it.summary" class="mt-0.5 truncate text-[11px] text-muted">
              {{ it.note || it.summary }}
            </p>
          </div>
          <span
            class="shrink-0 rounded px-1.5 py-0.5 text-[11px]"
            :class="{
              'bg-line text-muted': it.status === 'pending' || it.status === 'discarded',
              'bg-brand/10 text-brand': it.status === 'selected',
              'bg-warn/15 text-warn': it.status === 'drafting',
              'bg-ok/15 text-ok': it.status === 'done'
            }"
          >
            {{ STATUS[it.status]?.label || it.status }}
          </span>
          <div class="flex shrink-0 gap-1">
            <button
              v-if="STATUS[it.status]?.next"
              class="rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
              @click="move(it, STATUS[it.status].next)"
            >
              {{ STATUS[it.status].nextLabel }}
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[11px] hover:border-brand hover:text-brand"
              @click="toWorkspace(it)"
            >
              去写
            </button>
            <button
              v-if="it.status !== 'discarded'"
              class="rounded border border-line px-2 py-1 text-[11px] hover:text-danger"
              @click="move(it, 'discarded')"
            >
              放弃
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[11px] hover:text-danger"
              @click="remove(it)"
            >
              删
            </button>
          </div>
        </li>
      </ul>

      <Pagination :pagination="paging" @change="onPagingChange" />
    </div>

    <p v-if="toast" class="mt-3 text-[12px] text-danger">{{ toast }}</p>
  </PageShell>
</template>
