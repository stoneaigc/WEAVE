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

const posts = computed(() => data.value?.posts || [])
const postStats = computed(() => data.value?.postStats || null)

const postForm = ref({
  title: '',
  published_at: '',
  primary_value: '',
  interactions: '',
  content_type: '',
  word_count: ''
})
const addingPost = ref(false)

/**
 * 对比分析有两个来源，优先级不能搞反：
 *   1. GET 详情时后端已经算好的规则分析（免费、即时）——打开页面就能看
 *   2. 用户点「对比分析」后 POST 回来的（规则 + AI）——会覆盖上面那份，因为数据可能刚改过
 */
const analysis = ref(null)
const aiResult = ref(null)
const aiError = ref('')
const aiRaw = ref('')
const aiSkipped = ref('')
const analyzing = ref(false)

const ruleAnalysis = computed(() => analysis.value || data.value?.postAnalysis || null)

const CHART_TITLES = {
  titleLen: '标题长度（字）',
  feat_number: '标题含数字',
  feat_question: '标题带疑问/悬念',
  feat_review: '实测/复盘/清单类',
  weekday: '发布星期',
  gap: '发布间隔',
  wordCount: '篇幅（字）',
  contentType: '内容类型'
}

/** 只有一组有数据的维度不用画——一个柱子比不出任何东西 */
const chartRows = computed(() => {
  const ch = ruleAnalysis.value?.charts || {}
  return Object.entries(ch)
    .filter(([, groups]) => groups.filter((g) => g.median != null).length >= 2)
    .map(([k, groups]) => ({
      key: k,
      title: CHART_TITLES[k] || k,
      groups,
      max: Math.max(...groups.map((g) => g.median || 0), 1)
    }))
})

const barWidth = (row, v) => (!v ? 0 : Math.max(3, Math.round((v / row.max) * 100)))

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
  // 上一轮的粘贴/拉取痕迹要一起清：否则保存后 source 还带着 paste/auto
  pasteSource.value = false
  wxSource.value = false
  parsed.value = null
  pasteText.value = ''
}

async function load(resetForm = false) {
  loading.value = true
  loadError.value = ''
  try {
    data.value = (await api.getAccount(id)).data
    // 数据变了，上一轮的 AI 解读就过期了 —— 留着会跟新数据对不上，比没有更误导
    analysis.value = null
    aiResult.value = null
    aiError.value = ''
    aiRaw.value = ''
    aiSkipped.value = ''
    // 平时不重置：诊断 / 标记标记后也会 reload，不能把用户填了一半的表单冲掉
    if (resetForm || !form.value.period_start) prefill()
    await checkWechat()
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

/* ---------------- 粘贴识别 ---------------- *
 * 半自动采集的现实形态：四个平台里三个没有可用的官方取数接口，唯一有的公众号
 * 还要求账号已认证。与其做爬虫长期维护，不如承认「用户每周本来就要去后台看」——
 * 把最后一步抄数字省掉。识别出来还要人核一眼再保存，不许自动落库。
 */
const pasteText = ref('')
const parsing = ref(false)
const parsed = ref(null)
const pasteSource = ref(false)

async function parsePasted() {
  const text = pasteText.value.trim()
  if (!text) return
  parsing.value = true
  parsed.value = null
  try {
    const { data } = await api.parseMetrics(id, text)
    parsed.value = data
    if (!data.ok) {
      notify(data.note || '这段文本里没认出数值，直接手动填就行', 'warn')
      return
    }
    // 只回填认到的字段，没认到的留空由人补 —— 宁可少填不许代填
    const f = data.fields
    if (f.value != null) form.value.value = String(f.value)
    if (f.interactions != null) form.value.interactions = String(f.interactions)
    if (f.fans_total != null) form.value.fans_total = String(f.fans_total)
    if (f.posts != null) form.value.posts = String(f.posts)
    if (f.primary_metric) form.value.primary_metric = f.primary_metric
    pasteSource.value = true
    notify(data.missed?.length ? `认出 ${data.hit_count} 项，还差 ${data.missed.length} 项手动补一下` : '四项都认出来了，核一眼再保存')
  } catch (e) {
    notify(`识别失败：${e.message}`, 'error')
  } finally {
    parsing.value = false
  }
}

/** 认出来的每一项摆出来给用户核：让「它为什么会得出这个数」看得见 */
const parsedSummary = computed(() => {
  const p = parsed.value
  if (!p?.ok) return []
  const LABEL = { value: '主指标', interactions: '互动合计', fans_total: '粉丝', posts: '发文数' }
  const rows = [
    ['value', p.fields.value, p.hit.primary],
    ['interactions', p.fields.interactions, null],
    ['fans_total', p.fields.fans_total, p.hit.fans],
    ['posts', p.fields.posts, p.hit.posts]
  ]
  return rows
    .filter(([, v]) => v != null)
    .map(([k, v, h]) => ({
      label: LABEL[k],
      value: String(v),
      alias: k === 'interactions' ? p.hit.interactions.map((x) => `${x.alias} ${x.n}`).join(' + ') : h?.alias || ''
    }))
})

/* ---------------- 公众号官方取数 ---------------- *
 * 三个平台用不了官方接口，公众号能用但要求号已认证 + IP 白名单。
 * 所以入口只在「平台是公众号 且 凭据已填」时出现 —— 没填凭据的用户看到
 * 一个点了必失败的按钮，只会以为功能坏了。
 */
const wxReady = ref(false)
const wxBusy = ref(false)
const wxSource = ref(false)

async function checkWechat() {
  wxReady.value = false
  if (account.value?.platform !== '公众号') return
  try {
    wxReady.value = (await api.wechatStatus(id)).data?.enabled === true
  } catch {
    wxReady.value = false
  }
}

/** 按周期算出起止：周 = +6 天，月 = 下月同日减一天 */
const periodEnd = () => {
  const s = form.value.period_start
  if (!s) return ''
  const d = new Date(`${s}T00:00:00`)
  if (form.value.period === 'week') {
    d.setDate(d.getDate() + 6)
  } else {
    d.setMonth(d.getMonth() + 1)
    d.setDate(d.getDate() - 1)
  }
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

async function pullFromWechat() {
  const end = periodEnd()
  if (!end) return notify('先选周期起始日期', 'warn')
  wxBusy.value = true
  try {
    const { data } = await api.fetchWechatMetrics(id, form.value.period_start, end)
    const f = data.fields
    // 套成跟粘贴识别一样的形状，好让「认出了什么」复用同一块展示
    parsed.value = {
      ok: true,
      fields: f,
      missed: [],
      dict_used: '公众号',
      hit_count: 4,
      notes: data.notes || [],
      hit: {
        primary: { alias: '图文页阅读人数' },
        interactions: [{ alias: '分享 + 收藏' }],
        fans: { alias: '累计关注数' },
        posts: { alias: '本期群发次数' }
      }
    }
    form.value.value = String(f.value ?? '')
    form.value.interactions = String(f.interactions ?? '')
    form.value.fans_total = String(f.fans_total ?? '')
    form.value.posts = String(f.posts ?? '')
    form.value.primary_metric = f.primary_metric
    pasteSource.value = false
    wxSource.value = true
    notify('已拉取，核一眼再保存')
  } catch (e) {
    notify(`拉取失败：${e.message}`, 'error')
  } finally {
    wxBusy.value = false
  }
}

function clearPaste() {
  pasteText.value = ''
  parsed.value = null
  pasteSource.value = false
  wxSource.value = false
}

async function saveMetrics() {
  const wild = wildDiffs()
  if (wild.length && !confirm(`本期和上一期差了 5 倍以上，确认不是手滑多打/少打一个 0？\n\n${wild.join('\n')}`)) {
    return
  }

  /**
   * 同周期重复录入：后端 UNIQUE(account_id, period, period_start) 会走
   * ON CONFLICT DO UPDATE 直接覆盖，用户完全无感。健康分是拿历史跟自己比的，
   * 覆盖掉一期等于把后面所有基线带歪 —— 所以这里把原值摆出来让用户确认。
   */
  const dup = metrics.value.find(
    (m) => m.period === form.value.period && m.period_start === form.value.period_start
  )
  if (dup) {
    const ok = confirm(
      `该周期已有记录，保存会覆盖。\n\n` +
        `${dup.period_start}　${dup.primary_metric || '主指标'} ${dup.value ?? '—'}　互动 ${dup.interactions ?? '—'}　粉丝 ${dup.fans_total ?? '—'}\n\n` +
        `想录新一期请先改日期；确认覆盖就点「确定」。`
    )
    if (!ok) return
  }

  saving.value = true
  try {
    // period_end 没有任何输入控件（界面上只有起始日期），属于死字段，不再随提交带出去
    const { period_end, value, interactions, fans_total, posts, ...rest } = form.value
    const r = await api.saveMetrics(id, {
      ...rest,
      value: num(value),
      interactions: num(interactions),
      fans_total: num(fans_total),
      posts: num(posts),
      // 认出来的（paste）和官方拉回来的（auto）要分开标：将来回看某期数据
      // 异常时，得知道它是人手敲的还是机器取的
      source: wxSource.value ? 'auto' : pasteSource.value ? 'paste' : 'manual'
    })
    // 后端还会再判一次（防并发/前端状态过期），以它为准
    notify(r.message || '已保存本期指标', r.data?.isUpdate ? 'warn' : 'ok')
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

/** 当前填的周期是否已经录过：录过就在表单上直接标出来，不用等点保存才知道会被覆盖 */
const dupMetric = computed(
  () =>
    metrics.value.find((m) => m.period === form.value.period && m.period_start === form.value.period_start) || null
)

const maxValue = computed(() => Math.max(1, ...metrics.value.map((m) => m.value || 0)))
const priorityLabel = (p) => ({ high: '高', medium: '中', low: '低' }[p] || p)
const alertClass = (lv) => (lv === 'danger' ? 'border-danger/40 bg-danger/10 text-danger' : 'border-warn/40 bg-warn/10 text-warn')

/** 单篇记录：主指标、互动都允许留空（有些平台只能看到播放量），后端会存成 NULL 不当 0 */
async function addPost() {
  const title = postForm.value.title.trim()
  if (!title) return notify('先填标题', 'error')
  addingPost.value = true
  try {
    await api.createPost(id, {
      title,
      published_at: postForm.value.published_at || null,
      primary_value: num(postForm.value.primary_value),
      interactions: num(postForm.value.interactions),
      content_type: postForm.value.content_type.trim() || null,
      word_count: num(postForm.value.word_count)
    })
    postForm.value = {
      title: '',
      published_at: '',
      primary_value: '',
      interactions: '',
      content_type: '',
      word_count: ''
    }
    await load()
    notify('已记录单篇数据')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    addingPost.value = false
  }
}

/**
 * 点按钮才做的部分：让模型在规则结论之上给建议。
 * 规则结论即使 AI 挂了也照样返回，所以这里用 ok:true + aiError 的形态，不当失败处理。
 */
async function runPostAnalysis() {
  analyzing.value = true
  aiError.value = ''
  aiRaw.value = ''
  aiSkipped.value = ''
  try {
    const r = await api.analyzePosts(id)
    analysis.value = r.data.analysis
    aiResult.value = r.data.ai || null
    aiError.value = r.data.aiError || ''
    aiRaw.value = r.data.aiRaw || ''
    aiSkipped.value = r.data.aiSkipped || ''
    notify(r.data.ai ? '对比分析完成' : '已出统计结论')
  } catch (e) {
    notify(`分析失败：${e.message}`, 'error')
  } finally {
    analyzing.value = false
  }
}

async function removePost(p) {
  if (!confirm(`删除「${p.title}」这条单篇记录？`)) return
  try {
    await api.deletePost(id, p.id)
    await load()
    notify('已删除')
  } catch (e) {
    notify(e.message, 'error')
  }
}

const perfLabel = (p) => ({ high: '爆款', mid: '正常', low: '低迷' }[p] || '正常')
const perfClass = (p) =>
  ({
    high: 'bg-ok/15 text-ok',
    mid: 'bg-line text-muted',
    low: 'bg-danger/15 text-danger'
  }[p] || 'bg-line text-muted')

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

      <!-- 单篇内容表现（FR-12.2）：爆款与低迷一眼定位 -->
      <div class="mb-4 rounded-xl border border-line bg-white p-5">
        <div class="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <p class="text-[13px] font-medium">
              单篇内容表现
              <span v-if="posts.length" class="ml-1 text-[12px] text-muted">（{{ posts.length }} 篇）</span>
            </p>
            <p class="mt-0.5 text-[12px] text-muted">
              <template v-if="postStats && postStats.threshold">
                以中位数 {{ postStats.median }} 为基准：≥{{ postStats.threshold.high }} 标爆款，≤{{
                  postStats.threshold.low
                }} 标低迷。用中位数而不是均值，避免一篇爆款之后所有正常内容都被判成低迷。
              </template>
              <template v-else> 记几条单篇数据，才能看出哪类内容真的有效。 </template>
            </p>
          </div>
          <div v-if="postStats && postStats.count" class="flex items-center gap-3 text-[12px] text-muted">
            <span>均值 {{ postStats.avg ?? '—' }}</span>
            <span class="text-ok">最好 {{ postStats.best?.value ?? '—' }}</span>
            <span class="text-danger">最差 {{ postStats.worst?.value ?? '—' }}</span>
            <button
              class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
              :disabled="analyzing || !postStats.count"
              :title="
                ruleAnalysis && ruleAnalysis.usable < 4
                  ? '有效单篇不足 4 篇，AI 不会给解读，但统计结论照出'
                  : '按标题/类型/篇幅/时间维度算出规律，再让 AI 基于这些事实给建议'
              "
              @click="runPostAnalysis"
            >
              {{ analyzing ? '分析中…' : '对比分析' }}
            </button>
          </div>
        </div>

        <ul v-if="posts.length" class="mb-3 flex flex-col gap-1">
          <li
            v-for="p in posts"
            :key="p.id"
            class="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-[12px]"
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="truncate font-medium">{{ p.title }}</span>
                <span class="shrink-0 rounded px-1.5 py-0.5 text-[11px]" :class="perfClass(p.perf)">
                  {{ perfLabel(p.perf) }}
                </span>
              </div>
              <p class="mt-0.5 text-muted">
                <span v-if="p.published_at">{{ p.published_at }} · </span>主指标 {{ p.primary_value ?? '—' }} ·
                互动 {{ p.interactions ?? '—' }}
                <span v-if="p.interaction_rate != null"> · 互动率 {{ (p.interaction_rate * 100).toFixed(1) }}%</span>
                <span v-if="p.content_type"> · {{ p.content_type }}</span>
                <span v-if="p.word_count"> · {{ p.word_count }} 字</span>
              </p>
            </div>
            <button class="shrink-0 text-[12px] text-muted hover:text-danger" @click="removePost(p)">删</button>
          </li>
        </ul>
        <p v-else class="mb-3 text-[12px] text-muted">还没有单篇记录。录入后会一起喂给 AI 诊断，让建议落到「哪类内容有效」。</p>

        <!-- 对比结论：规则层打开就有（免费），AI 解读点按钮才跑（花钱） -->
        <div v-if="ruleAnalysis && ruleAnalysis.usable >= 2" class="mb-3 border-t border-line pt-3">
          <div class="mb-1 flex items-center justify-between">
            <p class="text-[12px] font-medium">对比结论</p>
            <p class="text-[11px]" :class="ruleAnalysis.reliable ? 'text-ok' : 'text-warn'">
              {{ ruleAnalysis.reliable ? '样本够，可作判断依据' : '样本偏少，仅作线索' }}
            </p>
          </div>
          <p class="mb-2 text-[12px] text-muted">{{ ruleAnalysis.headline }}</p>
          <p v-if="ruleAnalysis.dropped" class="mb-2 text-[11px] text-warn">
            另有 {{ ruleAnalysis.dropped }} 篇主指标缺失或为负数，已剔除不参与统计
          </p>

          <ul v-if="ruleAnalysis.findings.length" class="flex flex-col gap-2">
            <li v-for="f in ruleAnalysis.findings" :key="f.key" class="rounded-lg border border-line px-3 py-2">
              <div class="flex items-center gap-2">
                <span
                  class="shrink-0 rounded px-1.5 py-0.5 text-[11px]"
                  :class="f.strength === 'strong' ? 'bg-ok/15 text-ok' : 'bg-line text-muted'"
                >
                  {{ f.strength === 'strong' ? '较硬' : '线索' }}
                </span>
                <p class="text-[12px] font-medium">{{ f.title }}</p>
              </div>
              <p class="mt-1 text-[12px] leading-relaxed">{{ f.detail }}</p>
              <p class="mt-1 text-[11px] text-muted">{{ f.evidence }}</p>
            </li>
          </ul>

          <!-- 分组中位数对比：纯 CSS 横条，不引图表库。
               默认收起——结论文字里已经带了数字，图是给想细看的人准备的，
               全展开会把这张卡撑到 2000px 以上，反而不好扫。 -->
          <details v-if="chartRows.length" class="mt-3 rounded-lg border border-line px-3 py-2">
            <summary class="cursor-pointer text-[12px] text-muted">
              分组对比图（{{ chartRows.length }} 组，点开看各档中位数）
            </summary>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <div v-for="row in chartRows" :key="row.key">
                <p class="mb-1 text-[11px] text-muted">{{ row.title }}</p>
                <div class="flex flex-col gap-1">
                  <div v-for="g in row.groups" :key="g.label" class="flex items-center gap-2 text-[11px]">
                    <span class="w-[70px] shrink-0 truncate text-muted" :title="g.label">{{ g.label }}</span>
                    <div class="h-2 flex-1 overflow-hidden rounded bg-bg">
                      <div class="h-full bg-brand/70" :style="{ width: barWidth(row, g.median) + '%' }" />
                    </div>
                    <span class="w-12 shrink-0 text-right">{{ g.median ?? '—' }}</span>
                    <span class="w-8 shrink-0 text-right text-muted">{{ g.n }}篇</span>
                  </div>
                </div>
              </div>
            </div>
          </details>

          <!-- AI 解读 -->
          <div v-if="aiResult" class="mt-3 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2">
            <p class="text-[11px] text-muted">AI 解读{{ aiResult.model ? `（${aiResult.model}）` : '' }}</p>
            <p class="mt-1 text-[12px] font-medium">{{ aiResult.summary }}</p>
            <ul class="mt-2 flex flex-col gap-2">
              <li v-for="(it, i) in aiResult.items" :key="i" class="rounded bg-white px-2.5 py-2">
                <p class="text-[12px] font-medium">{{ it.advice }}</p>
                <p class="mt-0.5 text-[11px] text-muted">依据：{{ it.basis }}</p>
                <p class="mt-0.5 text-[11px]">下一篇：{{ it.action }}</p>
              </li>
            </ul>
          </div>
          <template v-else-if="aiError">
            <p class="mt-3 text-[12px] leading-relaxed text-warn">
              AI 解读未完成：{{ aiError }}。上面的规则结论不受影响，可到「AI 模型」页配置后点「对比分析」重试。
            </p>
            <p v-if="aiRaw" class="mt-1 break-all text-[11px] text-muted">模型原文：{{ aiRaw }}</p>
          </template>
          <p v-else-if="aiSkipped" class="mt-3 text-[12px] text-muted">{{ aiSkipped }}</p>
          <p v-else class="mt-3 text-[12px] text-muted">
            点右上「对比分析」可让 AI 基于以上事实给 3 条「下一篇怎么写」的建议（需先在设置页配置模型）。
          </p>
        </div>

        <div class="flex flex-col gap-2">
          <div class="grid gap-2 sm:grid-cols-4">
            <input
              v-model="postForm.title"
              placeholder="标题"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand sm:col-span-2"
            />
            <input
              v-model="postForm.published_at"
              type="date"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            />
            <input
              v-model="postForm.content_type"
              placeholder="类型（实测/观点/复盘，选填）"
              title="栏目或类型。填了才能比较「哪类内容有效」，这是最值钱的一维"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            />
          </div>
          <div class="grid gap-2 sm:grid-cols-4">
            <input
              v-model="postForm.primary_value"
              placeholder="主指标"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            />
            <input
              v-model="postForm.interactions"
              placeholder="互动"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            />
            <input
              v-model="postForm.word_count"
              placeholder="字数（选填）"
              title="填了才能比较「长文还是短文效果好」"
              class="rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            />
            <button
              class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
              :disabled="addingPost"
              @click="addPost"
            >
              {{ addingPost ? '记录中…' : '记录这一篇' }}
            </button>
          </div>
        </div>
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <!-- 录入 -->
        <div class="rounded-xl border border-line bg-white p-5">
          <p class="mb-1 text-[13px] font-medium">录入本期指标</p>
          <p class="mb-3 text-[12px] text-muted">从后台复制一段数据粘进来，或直接填下面 4 个字段</p>

          <!-- 粘贴识别：达不到 RESTful 的漂亮，但把每周最烦的一步省掉了 -->
          <div class="mb-3 rounded-lg border border-line bg-bg p-2.5">
            <textarea
              v-model="pasteText"
              rows="3"
              placeholder="从平台后台复制的数据，认其中的播放/曝光/赞+评+藏/粉丝/发文数"
              class="mb-1.5 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] leading-relaxed outline-none focus:border-brand"
            ></textarea>
            <div class="flex items-center gap-2">
              <button
                class="rounded-lg border border-brand px-3 py-1 text-[12px] text-brand-ink disabled:opacity-50"
                :disabled="parsing || !pasteText.trim()"
                @click="parsePasted"
              >
                {{ parsing ? '识别中…' : '自动识别' }}
              </button>
              <button v-if="parsed || pasteText" class="text-[12px] text-muted hover:text-brand-ink" @click="clearPaste">
                清空
              </button>
              <span v-if="parsed?.dict_used === '通用'" class="text-[12px] text-warn">
                这个平台没有专用规则，用的通用识别，看清了再保存
              </span>
              <div v-if="wxReady" class="mt-2 border-t border-line pt-2">
                <button
                  class="rounded-lg border border-brand px-3 py-1 text-[12px] text-brand-ink disabled:opacity-50"
                  :disabled="wxBusy || !form.period_start"
                  @click="pullFromWechat"
                >
                  {{ wxBusy ? '拉取中…' : '从公众号后台拉取本期' }}
                </button>
                <p class="mt-1 text-[12px] text-muted">
                  {{ form.period_start }} ~ {{ periodEnd() }}。需要已认证号且本机 IP 在白名单里。
                </p>
              </div>
            </div>
            <div v-if="parsed?.ok" class="mt-2 flex flex-col gap-0.5 text-[12px] leading-relaxed">
              <template v-for="d in parsedSummary" :key="d.label">
                <p v-if="d.value" class="text-muted">
                  {{ d.label }}
                  <span class="text-brand-ink">{{ d.value }}</span>
                  <span class="text-[12px]">← {{ d.alias }}</span>
                </p>
              </template>
              <p v-if="parsed.missed?.length" class="text-warn">
                没认出来：{{ parsed.missed.join('、') }}，请手动补
              </p>
            </div>
          </div>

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
          <p v-if="dupMetric" class="mb-2 rounded-lg bg-warn/10 px-2.5 py-1.5 text-[12px] leading-relaxed text-warn">
            该周期已录过：主指标 {{ dupMetric.value ?? '—' }}，互动 {{ dupMetric.interactions ?? '—' }}。保存会覆盖这一期。
          </p>
          <input
            v-model="form.primary_metric"
            placeholder="主指标名，如 阅读量"
            class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          />          <input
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

  </PageShell>
</template>
