<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'

const sources = ref([])
const lastRun = ref(null)
const busyKey = ref('')
const toast = ref('')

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
    toast.value = `加载失败：${e.message}`
  }
}

async function runOne(key) {
  busyKey.value = key
  try {
    const { data } = await api.collect(key)
    const r = data.results[0]
    toast.value = r.ok
      ? `${r.name}：${r.count} 条（新 ${r.inserted} / 更新 ${r.updated}）`
      : `${r.name}：${r.reason || r.error}`
    await load()
  } catch (e) {
    toast.value = `采集失败：${e.message}`
  } finally {
    busyKey.value = ''
  }
}

async function toggle(s) {
  try {
    await fetch(`/api/hotspots/sources/${s.key}/toggle`, { method: 'POST' })
    await load()
  } catch (e) {
    toast.value = `切换失败：${e.message}`
  }
}

onMounted(load)
</script>

<template>
  <PageShell
    title="数据源"
    desc="7 个定档源，有风控的一律不接。单源连续失败 3 次自动熔断 30 分钟。"
    step="FR-01 / FR-07 · Step 4"
  >
    <div v-if="lastRun" class="mb-4 rounded-xl border border-line bg-white p-4">
      <p class="text-[13px]">
        上次采集：
        <b>{{ lastRun.okCount }}/{{ lastRun.total }}</b> 源成功 · {{ lastRun.itemCount }} 条 · 耗时
        {{ lastRun.costMs }}ms
        <span class="ml-1 text-[11px] text-muted">{{ lastRun.finishedAt }}</span>
      </p>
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
              <p class="font-medium">{{ s.name }}</p>
              <p class="text-[11px] text-muted">{{ s.platform }} · {{ s.key }}</p>
            </td>
            <td class="px-4 py-2.5">
              <span class="rounded px-1.5 py-0.5 text-[11px]" :class="statusOf(s).cls">
                {{ statusOf(s).text }}
              </span>
              <span v-if="!s.enabled" class="ml-1 text-[11px] text-muted">已停用</span>
              <span v-if="s.circuit_until" class="ml-1 text-[11px] text-warn">
                至 {{ s.circuit_until.slice(11) }}
              </span>
            </td>
            <td class="px-4 py-2.5">{{ s.item_count }}</td>
            <td class="px-4 py-2.5 text-[12px] text-muted">{{ s.last_fetched_at || '—' }}</td>
            <td class="px-4 py-2.5 text-right">
              <button
                class="rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand disabled:opacity-50"
                :disabled="busyKey === s.key"
                @click="runOne(s.key)"
              >
                {{ busyKey === s.key ? '采集中' : '采集' }}
              </button>
              <button
                class="ml-2 rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand"
                @click="toggle(s)"
              >
                {{ s.enabled ? '停用' : '启用' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-if="toast" class="mt-3 text-[12px] text-muted">{{ toast }}</p>
  </PageShell>
</template>
