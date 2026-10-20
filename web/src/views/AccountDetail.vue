<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import PageShell from '../components/PageShell.vue'

const route = useRoute()
const id = Number(route.params.id)

const METRIC_HINT = {
  公众号: '阅读量',
  抖音: '播放量',
  小红书: '曝光量',
  B站: '播放量',
  视频号: '播放量',
  知乎: '阅读量',
  微博: '阅读量'
}

const { toast, notify } = useToast()
const data = ref(null)
const loading = ref(true)
const loadError = ref('')
const diagnosing = ref(false)
const saving = ref(false)

const form = ref({
  period: 'week',
  period_start: '',
  period_end: '',
  primary_metric: '',
  value: '',
  interactions: '',
  fans_total: '',
  posts: ''
})

const account = computed(() => data.value?.account || {})
const health = computed(() => data.value?.health || {})
const compare = computed(() => data.value?.compare || null)
const metrics = computed(() => data.value?.metrics || [])
const alerts = computed(() => data.value?.alerts || [])
// 加载失败时 data 仍是 null，模板里直接取 data.diagnosisItems 会抛 TypeError 白屏，所以走这个兜底
const diagnosisItems = computed(() => data.value?.diagnosisItems || [])

// 本地日期，不能用 toISOString()：那是 UTC，早上 8 点前算出来会是昨天，period_start 就录错了一天
const todayStr = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const pct = (r) => `${r >= 1 ? '+' : ''}${((r - 1) * 100).toFixed(0)}%`
const levelClass = (lv) => ({ healthy: 'text-ok', warning: 'text-warn', danger: 'text-danger' }[lv] || 'text-muted')

/** 录入时预填上期值：主指标名和粉丝数沿用，省掉重复输入 */
function prefill() {
  const last = metrics.value[metrics.value.length - 1]
  const p = account.value.platform || ''
  form.value = {
    period: 'week',
    period_start: todayStr(),
    period_end: '',
    primary_metric: last?.primary_metric || METRIC_HINT[p] || '阅读量',
    value: '',
    interactions: '',
    fans_total: last?.fans_total ?? '',
    posts: ''
  }
}

async function load(resetForm = false) {
  loading.value = true
  loadError.value = ''
  try {
    data.value = (await api.getAccount(id)).data
    // 平时不重置：诊断 / 标记标记后也会 reload，不能把用户填了一半的表单冲掉
    if (resetForm || !form.value.period_start) prefill()
  } catch (e) {
    loadError.value = e.message
    notify(`加载失败：${e.message}`, 'error')
  } finally {
    loading.value = false
  }
}

/**
 * FR-10 减摩擦：和上期差 5 倍以上，八成是多打或漏打一个 0。
 * 健康分是拿自己和自己比，录错一期会把后面几期的基线全带歪，所以拦一下。
 */
function wildDiffs() {
  const last = metrics.value[metrics.value.length - 1]
  if (!last) return []
  const checks = [
    ['主指标', Number(form.value.value), Number(last.value)],
    ['互动数', Number(form.value.interactions), Number(last.interactions)],
    ['粉丝总数', Number(form.value.fans_total), Number(last.fans_total)]
  ]
  const out = []
  for (const [label, cur, prev] of checks) {
    if (!cur || !prev) continue
    const r = cur / prev
    if (r > 5 || r < 0.2) out.push(`${label}：上期 ${prev} → 本期 ${cur}`)
  }
  return out
}

/** 空串直接提交会被后端 Number('') 成 0，等于把「粉丝 0」写进库，这里显式转成 null */
const num = (v) => {
  const n = Number(v)
  return v === '' || v == null || !Number.isFinite(n) ? null : n
}

async function saveMetrics() {
  const wild = wildDiffs()
  if (wild.length && !confirm(`本期和上一期差了 5 倍以上，确认不是手滑多打/少打一个 0？\n\n${wild.join('\n')}`)) {
    return
  }
  saving.value = true
  try {
    // period_end 没有任何输入控件（界面上只有起始日期），属于死字段，不再随提交带出去
    const { period_end, value, interactions, fans_total, posts, ...rest } = form.value
    await api.saveMetrics(id, {
      ...rest,
      value: num(value),
      interactions: num(interactions),
      fans_total: num(fans_total),
      posts: num(posts)
    })
    notify('已保存本期指标')
    // load 里的 prefill 有条件，这里显式要求它重置一次，省掉保存后再单独调一遍
    await load(true)
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    saving.value = false
  }
}

async function runDiagnose() {
  diagnosing.value = true
  notify('AI 诊断中…')
  try {
    await api.diagnose(id)
    await load()
    notify('诊断完成')
  } catch (e) {
    notify(`诊断失败：${e.message}`, 'error')
  } finally {
    diagnosing.value = false
  }
}

async function toTopic(item) {
  try {
    const r = await api.diagItemToTopic(item.id)
    item.to_topic_id = r.data.id
    item.adopted = 1
    notify(r.message)
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function toggleAdopt(item) {
  const next = item.adopted ? 0 : 1
  try {
    await api.toggleDiagAdopt(item.id, next)
    item.adopted = next
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function removeMetric(m) {
  if (!confirm(`删除 ${m.period_start} 这期记录？`)) return
  await api.deleteMetric(id, m.id)
  await load()
}

/**
 * 手动标记限流 / 违规：平台不给接口，只能人看到通知后录进来。
 * 标记后立刻变成一条预警，参与健康分之外的独立提示。
 */
async function setFlag(flag) {
  let note = ''
  if (flag) {
    note = prompt(flag === 'violation' ? '违规原因（可留空）：' : '疑似限流的原因（可留空）：') ?? ''
    if (note === null) return
  }
  try {
    await api.setAccountFlag(id, flag, note)
    await load()
    notify(flag ? '已标记，预警已生效' : '已取消标记')
  } catch (e) {
    notify(e.message, 'error')
  }
}

const maxValue = computed(() => Math.max(1, ...metrics.value.map((m) => m.value || 0)))
const priorityLabel = (p) => ({ high: '高', medium: '中', low: '低' }[p] || p)
const alertClass = (lv) => (lv === 'danger' ? 'border-danger/40 bg-danger/10 text-danger' : 'border-warn/40 bg-warn/10 text-warn')

onMounted(load)
</script>

<template>
  <PageShell
    title="单账号详情"
    desc="指标录入 → 健康分 → 历史对比 → AI 诊断 → 建议一键转选题（双引擎在这里闭合）。"
    step="FR-10 ~ FR-14 · Step 8"
  >
    <!-- 加载失败时 data 还是 null，必须单独给一条失败分支，否则下面的模板取值会崩 -->
    <p v-if="loadError" class="py-10 text-center text-[13px] text-danger">{{ loadError }}</p>
    <p v-else-if="loading" class="py-10 text-center text-[13px] text-muted">加载中…</p>

    <template v-else>
      <!-- 异常预警：独立成条，放在最上面，进入页面第一眼就看到 -->
      <div class="mb-4 rounded-xl border border-line bg-white p-5">
        <div class="mb-3 flex items-center justify-between">
          <p class="text-[13px] font-medium">
            异常预警
            <span v-if="alerts.length" class="ml-1 text-[12px] text-muted">（{{ alerts.length }} 条）</span>
          </p>
          <div class="flex gap-1">
            <button
              class="rounded border border-line px-2 py-1 text-[12px] hover:border-warn hover:text-warn"
              @click="setFlag('limited')"
            >
              标记疑似限流
            </button>
            <button
              class="rounded border border-line px-2 py-1 text-[12px] hover:border-danger hover:text-danger"
              @click="setFlag('violation')"
            >
              标记违规
            </button>
            <button
              v-if="account.flag"
              class="rounded border border-line px-2 py-1 text-[12px] hover:text-muted"
              @click="setFlag(null)"
            >
              取消标记
            </button>
          </div>
        </div>

        <p v-if="!alerts.length" class="text-[12px] text-muted">
          暂无异常。规则：掉粉 / 主指标环比降 ≥50% / 互动率连续 2 期下滑 / 手动标记限流违规。
        </p>
        <ul v-else class="flex flex-col gap-2">
          <li
            v-for="al in alerts"
            :key="al.code"
            class="rounded-lg border px-3 py-2 text-[12px]"
            :class="alertClass(al.level)"
          >
            <p class="font-medium">{{ al.title }} · {{ al.reason }}</p>
            <p class="mt-0.5 opacity-80">{{ al.detail }}</p>
          </li>
        </ul>
      </div>

      <div class="mb-4 grid gap-4 lg:grid-cols-3">
        <!-- 健康分 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="text-[12px] text-muted">{{ account.platform }} / {{ account.name }}</p>
          <p class="mt-2 text-[36px] font-semibold leading-none" :class="levelClass(health.level)">
            {{ health.score == null ? '—' : health.score }}
          </p>
          <p class="mt-1 text-[12px]" :class="levelClass(health.level)">
            {{ health.reason || '健康分（0-100）' }}
          </p>

          <div v-if="health.parts" class="mt-4 flex flex-col gap-2 border-t border-line pt-3">
            <div v-for="(v, k) in health.parts" :key="k" class="text-[12px]">
              <div class="flex justify-between">
                <span class="text-muted">{{ v.label }}</span>
                <span :class="v.ratio >= 1 ? 'text-ok' : 'text-danger'">{{ pct(v.ratio) }}</span>
              </div>
              <div class="mt-1 h-1.5 overflow-hidden rounded bg-line">
                <div class="h-full bg-brand" :style="{ width: v.score + '%' }" />
              </div>
            </div>
            <p class="mt-1 text-[12px] text-muted">
              稳定性：波动系数 {{ health.stability.cv }}，扣 {{ health.stability.penalty }} 分
            </p>
          </div>
        </div>

        <!-- 历史对比 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="mb-3 text-[13px] font-medium">历史对比</p>
          <p v-if="!compare" class="text-[12px] text-muted">至少 2 期数据才能对比</p>
          <template v-else>
            <div class="mb-3">
              <p class="text-[12px] text-muted">本期主指标</p>
              <p class="text-[18px] font-semibold">{{ compare.current }}</p>
            </div>
            <div class="flex flex-col gap-2 text-[12px]">
              <div class="flex items-center justify-between rounded-lg bg-bg px-3 py-2">
                <span class="text-muted">vs 近 8 期最好（{{ compare.vsBest.period_start }}）</span>
                <span :class="compare.vsBest.ratio >= 1 ? 'text-ok' : 'text-danger'">
                  {{ pct(compare.vsBest.ratio) }}
                </span>
              </div>
              <div class="flex items-center justify-between rounded-lg bg-bg px-3 py-2">
                <span class="text-muted">vs 近 4 期均值（{{ compare.vsAvg4.value }}）</span>
                <span :class="compare.vsAvg4.ratio >= 1 ? 'text-ok' : 'text-danger'">
                  {{ pct(compare.vsAvg4.ratio) }}
                </span>
              </div>
            </div>
            <p class="mt-2 text-[12px] text-muted">不跟别人比，只跟自己的峰值与近期水平比</p>
          </template>
        </div>

        <!-- 趋势 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="mb-3 text-[13px] font-medium">主指标趋势（{{ metrics.length }} 期）</p>
          <p v-if="metrics.length < 1" class="text-[12px] text-muted">还没有数据</p>
          <div v-else class="flex h-32 items-end gap-1.5">
            <div
              v-for="m in metrics.slice(-12)"
              :key="m.id"
              class="flex-1 rounded-t bg-brand/70"
              :style="{ height: Math.max(4, ((m.value || 0) / maxValue) * 100) + '%' }"
              :title="`${m.period_start}：${m.value}`"
            />
          </div>
          <p v-if="metrics.length" class="mt-2 text-[12px] text-muted">
            {{ metrics[metrics.length - 1].period_start }} 最新
          </p>
        </div>
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <!-- 录入 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="mb-1 text-[13px] font-medium">录入本期指标</p>
          <p class="mb-3 text-[12px] text-muted">只填 4 个字段，2 分钟搞定</p>

          <div class="mb-2 flex gap-2">
            <select v-model="form.period" class="rounded-lg border border-line px-2 py-1.5 text-[12px]">
              <option value="week">周</option>
              <option value="month">月</option>
            </select>
            <input
              v-model="form.period_start"
              type="date"
              class="flex-1 rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none focus:border-brand"
            />
          </div>
          <input
            v-model="form.primary_metric"
            placeholder="主指标名，如 阅读量"
            class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />
          <input
            v-model="form.value"
            placeholder="主指标数值"
            class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />
          <input
            v-model="form.interactions"
            placeholder="互动合计（赞+评+藏+转）"
            class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />
          <input
            v-model="form.fans_total"
            placeholder="粉丝总数"
            class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />
          <input
            v-model="form.posts"
            placeholder="本期发文数"
            class="mb-3 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />
          <p v-if="wildDiffs().length" class="mb-2 text-[12px] leading-relaxed text-warn">
            与上一期差 5 倍以上，保存时会再确认一次：
            <span v-for="(w, i) in wildDiffs()" :key="i" class="block">{{ w }}</span>
          </p>
          <button
            class="w-full rounded-lg bg-brand-ink py-2 text-[13px] text-white disabled:opacity-50"
            :disabled="saving"
            @click="saveMetrics"
          >
            {{ saving ? '保存中' : '保存本期' }}
          </button>
        </div>

        <!-- 历史记录 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="mb-3 text-[13px] font-medium">历史记录</p>
          <p v-if="!metrics.length" class="text-[12px] text-muted">还没有录入</p>
          <ul v-else class="flex flex-col gap-1">
            <li
              v-for="m in [...metrics].reverse()"
              :key="m.id"
              class="flex items-center justify-between rounded-lg border border-line px-2.5 py-2 text-[12px]"
            >
              <div>
                <p class="font-medium">{{ m.period_start }}</p>
                <p class="text-[12px] text-muted">
                  {{ m.primary_metric || '主指标' }} {{ m.value }} · 互动 {{ m.interactions }} · 粉丝
                  {{ m.fans_total }} · 发文 {{ m.posts }}
                </p>
              </div>
              <button class="ml-2 text-[12px] text-muted hover:text-danger" @click="removeMetric(m)">
                删
              </button>
            </li>
          </ul>
        </div>

        <!-- 诊断 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <div class="mb-3 flex items-center justify-between">
            <p class="text-[13px] font-medium">AI 诊断</p>
            <button
              class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
              :disabled="diagnosing || metrics.length < 2"
              :title="metrics.length < 2 ? '至少 2 期数据才能诊断' : ''"
              @click="runDiagnose"
            >
              {{ diagnosing ? '诊断中…' : '开始诊断' }}
            </button>
          </div>

          <p v-if="metrics.length < 2" class="text-[12px] text-muted">先录满 2 期，才有对比基准</p>
          <p v-else-if="!diagnosisItems.length" class="text-[12px] text-muted">
            还没诊断过。诊断会给出 3 条可执行的改进建议。
          </p>

          <ul v-else class="flex flex-col gap-2">
            <li
              v-for="it in diagnosisItems"
              :key="it.id"
              class="rounded-lg border border-line p-3"
            >
              <div class="flex items-center gap-2">
                <span
                  class="rounded px-1.5 py-0.5 text-[12px]"
                  :class="{
                    'bg-danger/15 text-danger': it.priority === 'high',
                    'bg-warn/15 text-warn': it.priority === 'medium',
                    'bg-line text-muted': it.priority === 'low'
                  }"
                >
                  {{ priorityLabel(it.priority) }}
                </span>
                <p class="text-[12px] font-medium">{{ it.problem }}</p>
              </div>
              <p class="mt-1 text-[12px] text-muted">依据：{{ it.basis }}</p>
              <p class="mt-0.5 text-[12px]">动作：{{ it.action }}</p>
              <div class="mt-2 flex gap-1">
                <button
                  v-if="!it.to_topic_id"
                  class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                  @click="toTopic(it)"
                >
                  转为选题
                </button>
                <span v-else class="rounded bg-ok/15 px-2 py-1 text-[12px] text-ok">已转选题</span>
                <button
                  class="rounded border border-line px-2 py-1 text-[12px]"
                  :class="it.adopted ? 'bg-ok/10 text-ok' : ''"
                  @click="toggleAdopt(it)"
                >
                  {{ it.adopted ? '已采纳' : '标采纳' }}
                </button>
              </div>
            </li>
          </ul>
        </div>
      </div>
    </template>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
