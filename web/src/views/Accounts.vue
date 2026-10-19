<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'

const DEFAULT_PAGING = { page: 1, perPage: 8, total: 0, totalPages: 1, from: 0, to: 0 }

const items = ref([])
const paging = ref({ ...DEFAULT_PAGING })
const loading = ref(false)
const toast = ref('')

const creating = ref(false)
const form = ref({ platform: '', name: '' })

async function load(page = paging.value.page, perPage = paging.value.perPage) {
  loading.value = true
  try {
    const { data } = await api.getAccounts({ page, perPage })
    items.value = data.items
    paging.value = data.pagination
  } catch (e) {
    toast.value = e.message
  } finally {
    loading.value = false
  }
}

async function submit() {
  if (!form.value.platform.trim() || !form.value.name.trim()) return
  try {
    await api.createAccount({ platform: form.value.platform.trim(), name: form.value.name.trim() })
    form.value = { platform: '', name: '' }
    creating.value = false
    await load()
  } catch (e) {
    toast.value = e.message
  }
}

async function remove(a) {
  if (!confirm(`删除账号「${a.platform} / ${a.name}」？其指标与诊断记录会一并删除。`)) return
  try {
    await api.deleteAccount(a.id)
    await load()
  } catch (e) {
    toast.value = e.message
  }
}

const levelClass = (lv) =>
  ({ healthy: 'text-ok', warning: 'text-warn', danger: 'text-danger' }[lv] || 'text-muted')
const levelLabel = (lv) => ({ healthy: '健康', warning: '需关注', danger: '预警' }[lv] || '数据不足')

const pct = (r) => `${r >= 0 ? '+' : ''}${((r - 1) * 100).toFixed(0)}%`

onMounted(() => load())
</script>

<template>
  <PageShell
    title="账号总览"
    desc="健康分只跟自己的历史比，不跟别人比。快照不足 2 期时显示「—」，不造假分。"
    step="FR-09 / FR-11 · Step 8"
  >
    <div class="mb-4 flex items-center justify-between">
      <p class="text-[12px] text-muted">每周录一次，只填 4 个字段：主指标、互动合计、粉丝总数、发文数</p>
      <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="creating = true">
        + 添加账号
      </button>
    </div>

    <div v-if="creating" class="mb-4 flex gap-2 rounded-xl border border-line bg-white p-4">
      <input
        v-model="form.platform"
        placeholder="平台，如 公众号"
        class="w-40 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
      />
      <input
        v-model="form.name"
        placeholder="账号名"
        class="w-48 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
      />
      <button class="rounded-lg bg-brand px-3 py-1.5 text-[12px] text-white" @click="submit">添加</button>
      <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="creating = false">
        取消
      </button>
    </div>

    <div v-if="loading" class="py-10 text-center text-[13px] text-muted">加载中…</div>
    <p v-else-if="!items.length" class="rounded-xl border border-line bg-white p-8 text-center text-[13px] text-muted">
      还没有账号。按计划监控 4 个：公众号 / 小红书 / 抖音 / B站
    </p>

    <div v-else class="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <div
        v-for="a in items"
        :key="a.id"
        class="rounded-xl border border-line bg-white p-5"
      >
        <div class="flex items-start justify-between">
          <div>
            <p class="text-[12px] text-muted">{{ a.platform }}</p>
            <p class="mt-0.5 text-[14px] font-medium">{{ a.name }}</p>
          </div>
          <button class="text-[12px] text-muted hover:text-danger" @click="remove(a)">删</button>
        </div>

        <p class="mt-4 text-[28px] font-semibold" :class="levelClass(a.health.level)">
          {{ a.health.score == null ? '—' : a.health.score }}
        </p>
        <p class="mt-0.5 text-[11px]" :class="levelClass(a.health.level)">
          {{ a.health.reason || levelLabel(a.health.level) }} · 已有 {{ a.metricCount }} 期
        </p>

        <div v-if="a.latest" class="mt-3 border-t border-line pt-2 text-[11px] text-muted">
          <p>
            {{ a.latest.primary_metric || '主指标' }} {{ a.latest.value }}
            <!-- 不足 2 期时后端不返回 parts，这里不能硬取，否则整页渲染崩掉 -->
            <span
              v-if="a.health.parts"
              :class="a.health.parts.trend.ratio >= 1 ? 'text-ok' : 'text-danger'"
            >
              {{ pct(a.health.parts.trend.ratio) }}
            </span>
            <span v-else class="text-muted">· 再录 1 期出环比</span>
          </p>
          <p>粉丝 {{ a.latest.fans_total }} · 本期发文 {{ a.latest.posts }}</p>
        </div>
        <p v-else class="mt-3 border-t border-line pt-2 text-[11px] text-muted">尚未录入指标</p>

        <router-link
          :to="`/accounts/${a.id}`"
          class="mt-3 block rounded-lg border border-line py-1.5 text-center text-[12px] hover:border-brand hover:text-brand"
        >
          详情 / 录入 / 诊断
        </router-link>
      </div>
    </div>

    <Pagination :pagination="paging" :sizes="[4, 8, 20]" @change="(p) => load(p.page, p.perPage)" />
    <p v-if="toast" class="mt-3 text-[12px] text-danger">{{ toast }}</p>
  </PageShell>
</template>
