<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import PageShell from '../components/PageShell.vue'

const sources = ref([])
const lastRun = ref(null)
const busyKey = ref('')
const { toast, notify } = useToast()

const STATUS_MAP = {
  ok: { text: '正常', cls: 'bg-ok/10 text-ok' },
  error: { text: '失败', cls: 'bg-danger/10 text-danger' },
  circuit: { text: '熔断中', cls: 'bg-warn/10 text-warn' },
  unknown: { text: '未采集', cls: 'bg-canvas text-muted' }
}

function statusOf(s) {
  return STATUS_MAP[s.status] || STATUS_MAP.unknown
}

async function load() {
  try {
    const { data } = await api.getSources()
    sources.value = data.sources
    lastRun.value = data.lastRun
  } catch (e) {
    notify(`加载失败：${e.message}`, 'error')
  }
}

async function runOne(key) {
  busyKey.value = key
  try {
    const { data } = await api.collect(key)
    const r = data.results[0]
    notify(
      r.ok
        ? `${r.name}：${r.count} 条（新 ${r.inserted} / 更新 ${r.updated}）`
        : `${r.name}：${r.reason || r.error}`,
      r.ok ? 'ok' : 'error'
    )
    await load()
  } catch (e) {
    notify(`采集失败：${e.message}`, 'error')
  } finally {
    busyKey.value = ''
  }
}

async function toggle(s) {
  try {
    await api.toggleSource(s.key)
    await load()
  } catch (e) {
    notify(`切换失败：${e.message}`, 'error')
  }
}

/* ---------- 自定义源（FR-07） ---------- */

const formOpen = ref(false)
const editingKey = ref('')
const testing = ref(false)
const submitting = ref(false)
const testResult = ref(null)

const blankForm = () => ({
  name: '',
  platform: '',
  endpoint: '',
  items_path: '',
  title_field: '',
  heat_field: '',
  url_field: '',
  summary_field: '',
  heat_kind: 'value'
})
const form = ref(blankForm())

function configOf() {
  const f = form.value
  return {
    items_path: f.items_path,
    title_field: f.title_field,
    heat_field: f.heat_field,
    url_field: f.url_field,
    summary_field: f.summary_field,
    heat_kind: f.heat_kind
  }
}

function openCreate() {
  form.value = blankForm()
  editingKey.value = ''
  testResult.value = null
  formOpen.value = true
}

function openEdit(s) {
  let cfg = {}
  try {
    cfg = JSON.parse(s.parser_json || '{}')
  } catch {
    cfg = {}
  }
  form.value = {
    name: s.name,
    platform: s.platform,
    endpoint: s.endpoint || '',
    items_path: cfg.items_path || '',
    title_field: cfg.title_field || '',
    heat_field: cfg.heat_field || '',
    url_field: cfg.url_field || '',
    summary_field: cfg.summary_field || '',
    heat_kind: cfg.heat_kind || 'value'
  }
  editingKey.value = s.key
  testResult.value = null
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  editingKey.value = ''
  testResult.value = null
}

/** 试采只解析不落库，先确认填对了再保存，免得存一堆废源 */
async function testOne() {
  testing.value = true
  testResult.value = null
  try {
    const r = await api.testSource({ url: form.value.endpoint, config: configOf() })
    testResult.value = { ok: true, message: r.message, preview: r.data.preview, count: r.data.count }
  } catch (e) {
    // 后端的 SSRF 拒绝文案原样透出，它比「保存失败」有用得多
    testResult.value = { ok: false, message: e.message }
  } finally {
    testing.value = false
  }
}

async function submit() {
  // 本地先验：空字段后端只会回一个 400，白跑一趟；内网地址的 SSRF 拒绝则由后端判定，文案原样展示
  const missing = [
    ['源名称', form.value.name],
    ['平台标签', form.value.platform],
    ['接口地址', form.value.endpoint]
  ]
    .filter(([, v]) => !String(v || '').trim())
    .map(([label]) => label)
  if (missing.length) {
    notify(`请先填写：${missing.join(' / ')}`, 'error')
    return
  }
  submitting.value = true
  try {
    if (editingKey.value) {
      const r = await api.updateSource(editingKey.value, {
        name: form.value.name,
        platform: form.value.platform,
        endpoint: form.value.endpoint,
        config: configOf()
      })
      notify(r.message)
    } else {
      const r = await api.createSource({
        name: form.value.name,
        platform: form.value.platform,
        endpoint: form.value.endpoint,
        config: configOf()
      })
      notify(r.message)
    }
    closeForm()
    await load()
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    submitting.value = false
  }
}

async function removeSource(s) {
  if (!confirm(`删除「${s.name}」？它采来的 ${s.item_count} 条热点会一起清掉。`)) return
  try {
    const r = await api.deleteSource(s.key)
    notify(`${r.message}（清理 ${r.data.removedHotspots} 条热点）`)
    await load()
  } catch (e) {
    notify(`删除失败：${e.message}`, 'error')
  }
}

onMounted(load)
</script>

<template>
  <PageShell
    title="数据源"
    desc="7 个定档源，有风控的一律不接。单源连续失败 3 次自动熔断 30 分钟；想盯的榜不在里面就自己加一个。"
    step="FR-01 / FR-07 · Step 4"
  >
    <!-- 新增按钮不能放进 lastRun 的条件块里：从未采集过时 lastRun 为 null，按钮会整个不渲染 -->
    <div class="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white p-4">
      <p v-if="lastRun" class="text-[13px]">
        上次采集：
        <b>{{ lastRun.okCount }}/{{ lastRun.total }}</b> 源成功 · {{ lastRun.itemCount }} 条 · 耗时
        {{ lastRun.costMs }}ms
        <span class="ml-1 text-[12px] text-muted">{{ lastRun.finishedAt }}</span>
      </p>
      <p v-else class="text-[13px] text-muted">还没有采集过</p>
      <button
        class="ml-auto rounded-lg border border-line px-3 py-1.5 text-[12px] hover:border-brand hover:text-brand-ink"
        @click="openCreate"
      >
        + 新增数据源
      </button>
    </div>

    <!-- 自定义源表单 -->
    <div v-if="formOpen" class="mb-4 rounded-xl border border-brand/40 bg-white p-4">
      <p class="mb-3 text-[13px] font-medium">{{ editingKey ? '编辑数据源' : '新增自定义数据源' }}</p>
      <div class="grid gap-2 sm:grid-cols-3">
        <input v-model="form.name" placeholder="源名称，如「少数派热榜」" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.platform" placeholder="平台标签，如「少数派」" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.endpoint" placeholder="接口地址 https://…" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.items_path" placeholder="列表路径，如 data.list" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.title_field" placeholder="标题字段，如 title" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.heat_field" placeholder="热度字段，如 hot_value" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.url_field" placeholder="链接字段（选填）" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <input v-model="form.summary_field" placeholder="摘要字段（选填）" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand" />
        <select v-model="form.heat_kind" class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand">
          <option value="value">热度口径：数值</option>
          <option value="rank">热度口径：排名序（只有榜位时选这个）</option>
        </select>
      </div>

      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button
          class="rounded-lg border border-line px-3 py-1.5 text-[12px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
          :disabled="testing || !form.endpoint"
          @click="testOne"
        >
          {{ testing ? '试采中…' : '试采一次' }}
        </button>
        <button
          class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
          :disabled="submitting"
          @click="submit"
        >
          {{ submitting ? '保存中' : '保存' }}
        </button>
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="closeForm">取消</button>
        <span class="text-[12px] text-muted">只支持返回 JSON 的接口；路径用点号，如 data.list[0].items</span>
      </div>

      <div v-if="testResult" class="mt-3 rounded-lg border border-line bg-canvas p-3">
        <p class="text-[12px]" :class="testResult.ok ? 'text-ok' : 'text-danger'">
          {{ testResult.ok ? testResult.message : `试采失败：${testResult.message}` }}
        </p>
        <ul v-if="testResult.preview" class="mt-2 flex flex-col gap-0.5">
          <li v-for="(p, i) in testResult.preview" :key="i" class="truncate text-[12px] text-muted">
            {{ i + 1 }}. {{ p.title }}
            <span v-if="p.heat_raw">· {{ p.heat_raw }}</span>
            <span v-else-if="p.rank">· 第 {{ p.rank }} 位</span>
          </li>
        </ul>
      </div>
    </div>

    <div class="overflow-hidden rounded-xl border border-line bg-white">
      <table class="w-full text-[13px]">
        <thead class="bg-canvas text-[12px] text-muted">
          <tr>
            <th class="px-4 py-2 text-left font-medium">源</th>
            <th class="px-4 py-2 text-left font-medium">状态</th>
            <th class="px-4 py-2 text-left font-medium">条数</th>
            <th class="px-4 py-2 text-left font-medium">上次采集</th>
            <th class="px-4 py-2 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          <tr v-for="s in sources" :key="s.key">
            <td class="px-4 py-2.5">
              <p class="font-medium">
                {{ s.name }}
                <span
                  class="ml-1 rounded px-1 py-0.5 text-[12px]"
                  :class="s.builtin ? 'bg-canvas text-muted' : 'bg-brand/10 text-brand-ink'"
                >
                  {{ s.builtin ? '内置' : '自定义' }}
                </span>
              </p>
              <p class="text-[12px] text-muted">{{ s.platform }} · {{ s.key }}</p>
            </td>
            <td class="px-4 py-2.5">
              <span class="rounded px-1.5 py-0.5 text-[12px]" :class="statusOf(s).cls">
                {{ statusOf(s).text }}
              </span>
              <span v-if="!s.enabled" class="ml-1 text-[12px] text-muted">已停用</span>
              <span v-if="s.circuit_until" class="ml-1 text-[12px] text-warn">
                至 {{ s.circuit_until.slice(11) }}
              </span>
            </td>
            <td class="px-4 py-2.5">{{ s.item_count }}</td>
            <td class="px-4 py-2.5 text-[12px] text-muted">{{ s.last_fetched_at || '—' }}</td>
            <td class="px-4 py-2.5 text-right whitespace-nowrap">
              <button
                class="rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
                :disabled="busyKey === s.key"
                @click="runOne(s.key)"
              >
                {{ busyKey === s.key ? '采集中' : '采集' }}
              </button>
              <button
                class="ml-2 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="toggle(s)"
              >
                {{ s.enabled ? '停用' : '启用' }}
              </button>
              <template v-if="!s.builtin">
                <button
                  class="ml-2 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                  @click="openEdit(s)"
                >
                  编辑
                </button>
                <button
                  class="ml-2 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-danger hover:text-danger"
                  @click="removeSource(s)"
                >
                  删除
                </button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
