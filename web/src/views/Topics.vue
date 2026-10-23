<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import { safeUrl } from '../utils/url.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const router = useRouter()
const { toast, notify } = useToast()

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
  { key: 'material', label: '来自素材' },
  { key: 'manual', label: '手工录入' },
  { key: 'monitor', label: '来自诊断' }
]

/** 视图切换：选题池 / 素材区（素材区承担 FR-08 的按需补搜） */
const view = ref('topics')

const DEFAULT_PAGING = { page: 1, perPage: 20, total: 0, totalPages: 1, from: 0, to: 0 }

const items = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const counts = ref({ all: 0, pending: 0, selected: 0, drafting: 0, done: 0, discarded: 0 })
const status = ref('')
const origin = ref('')
const keyword = ref('')
const loading = ref(false)

const creating = ref(false)
const newTopic = ref({ title: '', note: '', platform: '' })

const suggesting = ref(false)
const suggestions = ref([])
const suggestErr = ref('')

/* ---------- 素材区（FR-08 B 类按需补搜） ---------- */
const mpAvailable = ref(true)
const mpForm = ref({ keyword: '', num: 10, days: 0 })
const mpSearching = ref(false)
const mpResult = ref(null)
const mpErr = ref('')

const mats = ref([])
const matPaging = ref({ ...DEFAULT_PAGING, perPage: 10 })
const matStats = ref({ total: 0, used: 0, keywords: 0 })
const matKeyword = ref('')
const matChecked = ref([])
const matLoading = ref(false)

async function loadMaterials(page = matPaging.value.page, perPage = matPaging.value.perPage) {
  matLoading.value = true
  try {
    const { data } = await api.getMaterials({ keyword: matKeyword.value, page, perPage })
    mats.value = data.items
    matPaging.value = data.pagination
    matStats.value = data.stats
    matChecked.value = []
  } catch (e) {
    notify(`素材加载失败：${e.message}`, 'error')
  } finally {
    matLoading.value = false
  }
}

async function mpSearch() {
  const kw = mpForm.value.keyword.trim()
  if (!kw) return
  mpSearching.value = true
  mpErr.value = ''
  mpResult.value = null
  try {
    const { data, message } = await api.searchMaterials({
      keyword: kw,
      num: mpForm.value.num,
      days: mpForm.value.days
    })
    mpResult.value = { ...data, message }
    await loadMaterials(1)
  } catch (e) {
    mpErr.value = e.message
  } finally {
    mpSearching.value = false
  }
}

async function matToTopic(m) {
  try {
    const { message } = await api.materialToTopic(m.id)
    notify(message)
    await loadMaterials()
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function adoptChecked() {
  if (!matChecked.value.length) return
  try {
    const { message } = await api.materialsBatchToTopics(matChecked.value)
    notify(message)
    matChecked.value = []
    await loadMaterials()
    await load(1)
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function removeMat(m) {
  if (!confirm(`从素材区删除「${m.title}」？会先放进回收站，30 天内可还原。`)) return
  try {
    await api.deleteMaterial(m.id)
    await loadMaterials()
  } catch (e) {
    notify(`删除失败：${e.message}`, 'error')
  }
}

function switchView(v) {
  view.value = v
  if (v === 'materials') {
    loadMaterials(1)
    api.getMaterialStatus().then(({ data }) => (mpAvailable.value = data.available)).catch(() => {})
  }
}

function useKeyword(kw) {
  mpForm.value.keyword = kw
  switchView('materials')
}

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
    notify(`加载失败：${e.message}`, 'error')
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
    notify(e.message, 'error')
  }
}

async function remove(it) {
  if (!confirm(`删除选题「${it.title}」？会先放进回收站，30 天内可还原。`)) return
  try {
    await api.deleteTopic(it.id)
    await load()
  } catch (e) {
    notify(`删除失败：${e.message}`, 'error')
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
    notify(e.message, 'error')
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
    notify(e.message, 'error')
  }
}

function toWorkspace(it) {
  router.push(`/workspace?topic=${it.id}`)
}

const originTag = (it) =>
  it.from_monitor ? '诊断' : it.from_material ? '素材' : it.from_hot ? '热点' : '手工'

onMounted(() => load())
</script>

<template>
  <PageShell
    title="选题池"
    desc="热点一键转入、AI 建议选题、状态流转到成稿。条目标题双击可直接去写。"
    step="FR-03 / FR-08 · Step 5"
  >
    <div class="mb-3 flex items-center gap-2">
      <button
        class="rounded-lg px-3 py-1.5 text-[13px]"
        :class="view === 'topics' ? 'bg-brand-ink text-white' : 'border border-line'"
        @click="switchView('topics')"
      >
        选题池
      </button>
      <button
        class="rounded-lg px-3 py-1.5 text-[13px]"
        :class="view === 'materials' ? 'bg-brand-ink text-white' : 'border border-line'"
        @click="switchView('materials')"
      >
        素材区<span v-if="matStats.total" class="ml-1 text-[12px] opacity-70">{{ matStats.total }}</span>
      </button>
      <span class="text-[12px] text-muted">
        素材区 = 关键词触发的公众号文章检索，只在这、不进热榜排序
      </span>
    </div>

    <!-- ============ 素材区（FR-08 按需补搜） ============ -->
    <template v-if="view === 'materials'">
      <div class="mb-4 rounded-xl border border-line bg-white p-4">
        <p class="mb-2 text-[13px] font-medium">按需补搜：公众号文章</p>
        <p v-if="!mpAvailable" class="mb-2 text-[12px] text-warn">
          未检测到微信检索脚本，补搜不可用。设置环境变量
          <code class="rounded bg-line px-1">WECHAT_SEARCH_SCRIPT</code> 指向
          scripts/search_wechat.js 后重启服务即可。
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="mpForm.keyword"
            placeholder="检索关键词，如 AI 编程"
            class="w-56 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
            :disabled="!mpAvailable"
            @keyup.enter="mpSearch"
          />
          <label class="text-[12px] text-muted">
            条数
            <select
              v-model.number="mpForm.num"
              class="ml-1 rounded border border-line px-1.5 py-1 text-[12px] outline-none"
            >
              <option :value="5">5</option>
              <option :value="10">10</option>
              <option :value="20">20</option>
            </select>
          </label>
          <label class="text-[12px] text-muted">
            最近
            <select
              v-model.number="mpForm.days"
              class="ml-1 rounded border border-line px-1.5 py-1 text-[12px] outline-none"
            >
              <option :value="0">不限</option>
              <option :value="7">7 天</option>
              <option :value="30">30 天</option>
              <option :value="365">1 年</option>
            </select>
          </label>
          <button
            class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
            :disabled="mpSearching || !mpAvailable"
            @click="mpSearch"
          >
            {{ mpSearching ? '检索中…' : '开始补搜' }}
          </button>
        </div>
        <p v-if="mpResult" class="mt-2 text-[12px] text-ok">{{ mpResult.message }}</p>
        <p v-if="mpErr" class="mt-2 text-[12px] text-danger">{{ mpErr }}</p>
      </div>

      <div class="rounded-xl border border-line bg-white p-4">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <input
            v-model="matKeyword"
            placeholder="按检索词过滤"
            class="w-48 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
            @keyup.enter="loadMaterials(1)"
          />
          <span class="text-[12px] text-muted">
            共 {{ matStats.total }} 篇 · 已转选题 {{ matStats.used }} · {{ matStats.keywords }} 个检索词
          </span>
          <button
            class="ml-auto rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
            :disabled="!matChecked.length"
            @click="adoptChecked"
          >
            收录所选进选题池{{ matChecked.length ? `（${matChecked.length}）` : '' }}
          </button>
        </div>

        <p v-if="!mats.length && !matLoading" class="py-8 text-center text-[13px] text-muted">
          素材区是空的。输入关键词触发补搜，找对标文章和可用素材。
        </p>
        <p v-if="matLoading" class="py-8 text-center text-[13px] text-muted">加载中…</p>

        <ul v-else class="divide-y divide-line">
          <li v-for="m in mats" :key="m.id" class="flex items-start gap-3 py-3">
            <input v-model="matChecked" type="checkbox" :value="m.id" class="mt-1" />
            <div class="min-w-0 flex-1">
              <!-- 素材 URL 同样来自外部抓取，只放行 http/https，非法的降级成纯文本 -->
              <a
                v-if="safeUrl(m.url)"
                :href="safeUrl(m.url)"
                target="_blank"
                rel="noopener"
                class="text-[13px] font-medium hover:text-brand-ink"
                >{{ m.title }}</a
              >
              <p v-else class="text-[13px] font-medium">{{ m.title }}</p>
              <p v-if="m.summary" class="mt-0.5 line-clamp-2 text-[12px] text-muted">{{ m.summary }}</p>
              <p class="mt-0.5 text-[12px] text-muted">
                {{ m.source_account || '公众号' }}<span v-if="m.published_at"> · {{ m.published_at }}</span>
                · 检索词「{{ m.keyword }}」
                <span v-if="m.topic_id" class="ml-1 text-ok">已转选题</span>
              </p>
            </div>
            <div class="flex shrink-0 gap-1">
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="matToTopic(m)"
              >
                转选题
              </button>
              <button
                class="rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
                @click="removeMat(m)"
              >
                删
              </button>
            </div>
          </li>
        </ul>

        <Pagination :pagination="matPaging" @change="(p) => loadMaterials(p.page, p.perPage)" />
      </div>
    </template>

    <!-- ============ 选题池 ============ -->
    <template v-else>
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <button
        v-for="t in TABS"
        :key="t.key"
        class="rounded-lg border px-2.5 py-1 text-[12px]"
        :class="status === t.key ? 'border-brand text-brand-ink' : 'border-line'"
        @click="setStatus(t.key)"
      >
        {{ t.label }}<span class="ml-1 text-muted">{{ t.key ? counts[t.key] : counts.all }}</span>
      </button>

      <div class="ml-auto flex items-center gap-2">
        <select
          v-model="origin"
          aria-label="按来源筛选选题"
          class="rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none"
          @change="onOriginChange"
        >
          <option v-for="o in ORIGINS" :key="o.key" :value="o.key">{{ o.label }}</option>
        </select>
        <input
          v-model="keyword"
          aria-label="搜索选题"
          placeholder="搜索选题"
          class="w-40 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          @keyup.enter="load(1)"
        />
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="creating = true">
          + 手工录入
        </button>
        <button
          class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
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
        <button class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white" @click="adopt">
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
        <button class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white" @click="submitNew">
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
          <span class="mt-0.5 w-10 shrink-0 text-[12px] text-muted">{{ originTag(it) }}</span>
          <div class="min-w-0 flex-1">
            <p class="cursor-pointer text-[13px] font-medium" @dblclick="toWorkspace(it)">
              {{ it.title }}
            </p>
            <p v-if="it.note || it.summary" class="mt-0.5 truncate text-[12px] text-muted">
              {{ it.note || it.summary }}
            </p>
          </div>
          <span
            class="shrink-0 rounded px-1.5 py-0.5 text-[12px]"
            :class="{
              'bg-line text-muted': it.status === 'pending' || it.status === 'discarded',
              'bg-brand/10 text-brand-ink': it.status === 'selected',
              'bg-warn/15 text-warn': it.status === 'drafting',
              'bg-ok/15 text-ok': it.status === 'done'
            }"
          >
            {{ STATUS[it.status]?.label || it.status }}
          </span>
          <div class="flex shrink-0 gap-1">
            <button
              v-if="STATUS[it.status]?.next"
              class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
              @click="move(it, STATUS[it.status].next)"
            >
              {{ STATUS[it.status].nextLabel }}
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
              @click="useKeyword(it.title)"
            >
              补搜素材
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
              @click="toWorkspace(it)"
            >
              去写
            </button>
            <button
              v-if="it.status !== 'discarded'"
              class="rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
              @click="move(it, 'discarded')"
            >
              放弃
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
              @click="remove(it)"
            >
              删
            </button>
          </div>
        </li>
      </ul>

      <Pagination :pagination="paging" @change="onPagingChange" />
    </div>
    </template>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
