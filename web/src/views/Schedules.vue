<script setup>
/**
 * 定时任务 + 通知通道。
 *
 * 这一页解决的是「每天要不要人守着」：
 * 采集、日报、巡检这些重复动作在这里排好时间，结果通过群机器人推到手机，
 * 人只需要看消息、决定要不要写。
 */
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import PageShell from '../components/PageShell.vue'

const { toast, notify } = useToast()

const loading = ref(false)
const meta = ref({ types: [], kinds: [], weekdays: [] })
const items = ref([])
const channels = ref([])
const channelTypes = ref([])

/* ------------------------------- 通知通道 ------------------------------- */
const chEditing = ref(null) // null=收起 / 'new'=新增 / 数字=编辑
const chForm = ref({ name: '', type: 'wecom', webhook: '', secret: '' })
const chBusy = ref(null)

function openChannelNew() {
  chEditing.value = 'new'
  chForm.value = { name: '', type: 'wecom', webhook: '', secret: '' }
}

function openChannelEdit(c) {
  chEditing.value = c.id
  // webhook 服务端只回掩码，这里留空 = 不修改；用户填了才算改地址
  chForm.value = { name: c.name, type: c.type, webhook: '', secret: '' }
}

async function submitChannel() {
  const f = chForm.value
  if (!f.name.trim() || (!f.webhook.trim() && chEditing.value === 'new')) {
    notify('名称和 Webhook 地址都要填', 'error')
    return
  }
  try {
    if (chEditing.value === 'new') {
      await api.createNotify(f)
      notify('通道已添加，建议先点「测试」确认能收到')
    } else {
      await api.updateNotify(chEditing.value, f)
      notify('已保存')
    }
    chEditing.value = null
    await load()
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function testChannel(c) {
  chBusy.value = c.id
  try {
    await api.testNotify(c.id)
    notify('已发送测试消息，去群里看看')
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    chBusy.value = null
  }
}

async function toggleChannel(c) {
  try {
    await api.toggleNotify(c.id)
    await load()
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function removeChannel(c) {
  if (!confirm(`删除通道「${c.name}」？`)) return
  try {
    await api.deleteNotify(c.id)
    await load()
    notify('已删除')
  } catch (e) {
    notify(e.message, 'error')
  }
}

/* -------------------------------- 定时任务 -------------------------------- */
// DEFAULT_CONFIG 必须排在最前面：下面 form 的初始值会**同步调用** blankTask()，
// 而 blankTask 要读这个对象。写反了会撞上 const 的暂时性死区（TDZ），
// 表现为整个页面白屏 + 控制台 Cannot access 'X' before initialization。
const DEFAULT_CONFIG = {
  collect: {},
  daily_digest: { topN: 10, windowHours: 24, onlyAi: true },
  account_alert: { skipIfEmpty: true },
  prune: { days: 30 },
  backup: { force: false },
  // dry_run 默认 true：新增的自动录入先当观察期，默认直接写库等于逼用户在
  // 还没核过口径之前就接受它的数据
  sync_metrics: { dry_run: true },
  remind: { text: '' }
}

const editing = ref(null)
const form = ref(blankTask())
const runningId = ref(null)
const runs = ref({}) // scheduleId -> runs[]
const openRuns = ref(null)

function blankTask() {
  return {
    name: '',
    type: 'daily_digest',
    kind: 'daily',
    time_of_day: '09:00',
    weekdays: [1],
    interval_min: 120,
    channel_id: '',
    config: { ...DEFAULT_CONFIG.daily_digest }
  }
}

function openTaskNew() {
  editing.value = 'new'
  form.value = blankTask()
}

function openTaskEdit(s) {
  editing.value = s.id
  form.value = {
    name: s.name,
    type: s.type,
    kind: s.kind,
    time_of_day: s.time_of_day || '09:00',
    weekdays: String(s.weekdays || '1').split(',').map(Number),
    interval_min: s.interval_min || 120,
    channel_id: s.channel_id || '',
    config: { ...DEFAULT_CONFIG[s.type], ...(s.config || {}) }
  }
}

function onTypeChange() {
  form.value.config = { ...(DEFAULT_CONFIG[form.value.type] || {}) }
}

function toggleWeekday(d) {
  const list = form.value.weekdays
  const i = list.indexOf(d)
  if (i >= 0) list.splice(i, 1)
  else list.push(d)
  list.sort((a, b) => a - b)
}

/** 频率的人话描述，列表里直接看，不用去猜字段 */
function rhythmText(s) {
  if (s.kind === 'interval') return `每 ${s.interval_min} 分钟`
  const names = ['', '一', '二', '三', '四', '五', '六', '日']
  const days = String(s.weekdays || '')
    .split(',')
    .filter(Boolean)
    .map((n) => names[Number(n)] || '')
    .join('、')
  if (s.kind === 'weekly') return `每周 ${days || '—'} ${s.time_of_day}`
  return `每天 ${s.time_of_day}`
}

const statusClass = (st) =>
  ({ ok: 'text-ok', fail: 'text-danger', running: 'text-muted' }[st] || 'text-muted')
const statusLabel = (st) => ({ ok: '成功', fail: '失败', running: '运行中' }[st] || '未执行')

async function submitTask() {
  const f = form.value
  if (!f.name.trim()) return notify('先给任务起个名字', 'error')
  if (f.kind === 'weekly' && !f.weekdays.length) return notify('每周任务至少选一天', 'error')

  const payload = {
    name: f.name.trim(),
    type: f.type,
    kind: f.kind,
    time_of_day: f.kind === 'interval' ? null : f.time_of_day,
    weekdays: f.kind === 'weekly' ? f.weekdays.join(',') : null,
    interval_min: f.kind === 'interval' ? Number(f.interval_min) : null,
    channel_id: f.channel_id === '' ? null : Number(f.channel_id),
    config: f.config
  }
  try {
    if (editing.value === 'new') {
      await api.createSchedule(payload)
      notify('任务已创建')
    } else {
      await api.updateSchedule(editing.value, payload)
      notify('已保存')
    }
    editing.value = null
    await load()
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function toggleTask(s) {
  try {
    await api.toggleSchedule(s.id)
    await load()
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function runTask(s) {
  runningId.value = s.id
  try {
    const { data } = await api.runSchedule(s.id)
    notify(data.ok ? `执行完成：${data.message}` : `执行失败：${data.message}`, data.ok ? 'ok' : 'error')
    await load()
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    runningId.value = null
  }
}

async function removeTask(s) {
  if (!confirm(`删除任务「${s.name}」？运行记录会一并删除。`)) return
  try {
    await api.deleteSchedule(s.id)
    await load()
    notify('已删除')
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function toggleRuns(id) {
  if (openRuns.value === id) {
    openRuns.value = null
    return
  }
  openRuns.value = id
  if (!runs.value[id]) {
    try {
      runs.value[id] = (await api.getScheduleRuns(id)).data.items
    } catch (e) {
      notify(e.message, 'error')
    }
  }
}

async function load() {
  loading.value = true
  try {
    const [m, s, n] = await Promise.all([api.getScheduleTypes(), api.getSchedules(), api.getNotifies()])
    meta.value = m.data
    items.value = s.data.items
    channels.value = n.data.items
    channelTypes.value = n.data.types
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <PageShell
    title="定时任务"
    desc="把重复动作排进时间表，结果直接推到群里 —— 不用每天记得开一次后台。"
    step="定时任务 · 通知通道"
  >
    <!-- ------------------------------ 通知通道 ------------------------------ -->
    <section class="mb-8">
      <div class="mb-3 flex items-center justify-between">
        <div>
          <h2 class="text-[14px] font-medium">通知通道</h2>
          <p class="mt-0.5 text-[12px] text-muted">
            任务跑完往哪儿发。群机器人只需要一个 Webhook 地址，不用申请应用、不用审核。
          </p>
        </div>
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="openChannelNew">
          + 添加通道
        </button>
      </div>

      <div v-if="chEditing !== null" class="mb-3 rounded-xl border border-line bg-white p-4">
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="chForm.name"
            placeholder="通道名，如 AI 日报群"
            class="w-44 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <select
            v-model="chForm.type"
            class="w-52 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          >
            <option v-for="t in channelTypes" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
          <input
            v-model="chForm.webhook"
            :placeholder="chEditing === 'new' ? 'Webhook 地址' : '留空表示不修改地址'"
            class="min-w-[240px] flex-1 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <input
            v-if="channelTypes.find((t) => t.key === chForm.type)?.sign"
            v-model="chForm.secret"
            placeholder="加签密钥（可选）"
            class="w-40 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
        </div>
        <p class="mt-2 text-[12px] text-muted">
          {{ channelTypes.find((t) => t.key === chForm.type)?.hint }}
        </p>
        <div class="mt-3 flex gap-2">
          <button class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white" @click="submitChannel">
            保存
          </button>
          <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="chEditing = null">
            取消
          </button>
        </div>
      </div>

      <div v-if="loading" class="py-6 text-center text-[13px] text-muted">加载中…</div>
      <p
        v-else-if="!channels.length"
        class="rounded-xl border border-line bg-white p-6 text-center text-[13px] text-muted"
      >
        还没有通道。先在这里加一个群机器人，任务才有地方推送结果。
      </p>
      <div v-else class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <div v-for="c in channels" :key="c.id" class="rounded-xl border border-line bg-white p-4">
          <div class="flex items-start justify-between">
            <div class="min-w-0">
              <p class="truncate text-[13px] font-medium">{{ c.name }}</p>
              <p class="mt-0.5 text-[12px] text-muted">{{ c.type_label }}</p>
            </div>
            <button
              class="shrink-0 rounded-md border border-line px-2 py-0.5 text-[11px]"
              :class="c.enabled ? 'text-ok' : 'text-muted'"
              @click="toggleChannel(c)"
            >
              {{ c.enabled ? '启用中' : '已停用' }}
            </button>
          </div>
          <p class="mt-2 truncate text-[12px] text-muted" :title="c.webhook_mask">{{ c.webhook_mask }}</p>
          <div class="mt-3 flex items-center gap-2 text-[12px]">
            <button class="text-brand-ink hover:underline" :disabled="chBusy === c.id" @click="testChannel(c)">
              {{ chBusy === c.id ? '发送中…' : '测试' }}
            </button>
            <button class="text-muted hover:text-ink" @click="openChannelEdit(c)">编辑</button>
            <button class="ml-auto text-muted hover:text-danger" @click="removeChannel(c)">删除</button>
          </div>
        </div>
      </div>
    </section>

    <!-- ------------------------------ 定时任务 ------------------------------ -->
    <section>
      <div class="mb-3 flex items-center justify-between">
        <div>
          <h2 class="text-[14px] font-medium">定时任务</h2>
          <p class="mt-0.5 text-[12px] text-muted">
            服务要开着才会按时跑 —— 单机工具不常驻，关机期间的任务不顺延补跑。
          </p>
        </div>
        <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="openTaskNew">
          + 新建任务
        </button>
      </div>

      <div v-if="editing !== null" class="mb-3 rounded-xl border border-line bg-white p-4">
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="form.name"
            placeholder="任务名，如 每日 9 点热点日报"
            class="w-56 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <select
            v-model="form.type"
            class="w-48 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
            @change="onTypeChange"
          >
            <option v-for="t in meta.types" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
          <select
            v-model="form.kind"
            class="w-36 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          >
            <option v-for="k in meta.kinds" :key="k.key" :value="k.key">{{ k.label }}</option>
          </select>
          <input
            v-if="form.kind !== 'interval'"
            v-model="form.time_of_day"
            type="time"
            class="w-28 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <input
            v-else
            v-model.number="form.interval_min"
            type="number"
            min="5"
            class="w-24 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <span v-if="form.kind === 'interval'" class="text-[12px] text-muted">分钟</span>
          <select
            v-model="form.channel_id"
            class="w-44 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          >
            <option value="">不推送（只留记录）</option>
            <option v-for="c in channels" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </div>

        <div v-if="form.kind === 'weekly'" class="mt-2 flex items-center gap-1.5">
          <span class="text-[12px] text-muted">执行日</span>
          <button
            v-for="d in meta.weekdays"
            :key="d.key"
            class="h-7 w-7 rounded-lg border text-[12px]"
            :class="
              form.weekdays.includes(d.key)
                ? 'border-brand bg-brand-bg text-brand-ink'
                : 'border-line text-muted'
            "
            @click="toggleWeekday(d.key)"
          >
            {{ d.label }}
          </button>
        </div>

        <div v-if="form.type === 'daily_digest'" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
          <span>取 TOP</span>
          <input
            v-model.number="form.config.topN"
            type="number"
            min="1"
            max="30"
            class="w-16 rounded-lg border border-line px-2 py-1 outline-none focus:border-brand"
          />
          <span>条，窗口</span>
          <input
            v-model.number="form.config.windowHours"
            type="number"
            min="1"
            max="72"
            class="w-16 rounded-lg border border-line px-2 py-1 outline-none focus:border-brand"
          />
          <span>小时</span>
          <label class="ml-2 flex items-center gap-1.5">
            <input v-model="form.config.onlyAi" type="checkbox" />
            只看 AIHOT 的 AI 源
          </label>
        </div>
        <div v-else-if="form.type === 'prune'" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
          <span>保留</span>
          <input
            v-model.number="form.config.days"
            type="number"
            min="1"
            class="w-16 rounded-lg border border-line px-2 py-1 outline-none focus:border-brand"
          />
          <span>天，更早的热点与热度日志会被删除</span>
        </div>
        <label v-else-if="form.type === 'account_alert'" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
          <input v-model="form.config.skipIfEmpty" type="checkbox" />
          全部正常时不推送（只在有异常时打扰你）
        </label>
        <label v-else-if="form.type === 'backup'" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
          <input v-model="form.config.force" type="checkbox" />
          覆盖当天已有备份（不勾则当天只留一份）
        </label>
        <label v-if="form.type === 'sync_metrics'" class="mt-2 flex items-center gap-2 text-[12px] text-muted">
          <input v-model="form.config.dry_run" type="checkbox" />
          仅预览（推荐先这样跑两周，确认口径对得上再关掉）
        </label>
        <div v-else-if="form.type === 'remind'" class="mt-2">
          <input
            v-model="form.config.text"
            placeholder="提醒语，如：周六 10 点该发文了（留空则用默认文案）"
            class="w-full rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
          />
          <p class="mt-1 text-[12px] text-muted">推送时会顺带列出待发成稿与在做选题</p>
        </div>

        <p class="mt-2 text-[12px] text-muted">
          {{ meta.types.find((t) => t.key === form.type)?.desc }}
        </p>
        <div class="mt-3 flex gap-2">
          <button class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white" @click="submitTask">保存</button>
          <button class="rounded-lg border border-line px-3 py-1.5 text-[12px]" @click="editing = null">取消</button>
        </div>
      </div>

      <p v-if="!loading && !items.length" class="rounded-xl border border-line bg-white p-8 text-center text-[13px] text-muted">
        还没有任务。常用搭配：每天 9 点「每日热点日报」推到群里，每周一 10 点「账号巡检」。
      </p>

      <div v-else class="flex flex-col gap-3">
        <div
          v-for="s in items"
          :key="s.id"
          class="rounded-xl border border-line bg-white p-4"
          :class="s.enabled ? '' : 'opacity-60'"
        >
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="text-[14px] font-medium">{{ s.name }}</span>
            <span class="rounded-md bg-canvas px-2 py-0.5 text-[12px] text-muted">{{ s.type_label }}</span>
            <span class="text-[12px] text-muted">{{ rhythmText(s) }}</span>
            <span class="text-[12px] text-muted">
              → {{ s.channel_name || '不推送' }}
            </span>
            <button
              class="ml-auto rounded-md border border-line px-2 py-0.5 text-[11px]"
              :class="s.enabled ? 'text-ok' : 'text-muted'"
              @click="toggleTask(s)"
            >
              {{ s.enabled ? '启用中' : '已停用' }}
            </button>
          </div>

          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
            <span>下次：{{ s.next_run_at || '—' }}</span>
            <span>上次：{{ s.last_run_at || '从未' }}</span>
            <span :class="statusClass(s.last_status)">{{ statusLabel(s.last_status) }}</span>
            <span v-if="s.last_message" class="min-w-0 flex-1 truncate" :title="s.last_message">
              {{ s.last_message }}
            </span>
          </div>

          <div class="mt-3 flex items-center gap-3 text-[12px]">
            <button
              class="rounded-lg border border-line px-2.5 py-1 hover:border-brand hover:text-brand-ink"
              :disabled="runningId === s.id"
              @click="runTask(s)"
            >
              {{ runningId === s.id ? '执行中…' : '立即执行' }}
            </button>
            <button class="text-muted hover:text-ink" @click="openTaskEdit(s)">编辑</button>
            <button class="text-muted hover:text-ink" @click="toggleRuns(s.id)">
              {{ openRuns === s.id ? '收起记录' : '运行记录' }}
            </button>
            <button class="ml-auto text-muted hover:text-danger" @click="removeTask(s)">删除</button>
          </div>

          <div v-if="openRuns === s.id" class="mt-3 border-t border-line pt-3">
            <p v-if="!(runs[s.id] || []).length" class="text-[12px] text-muted">还没有执行记录</p>
            <div v-else class="flex flex-col gap-1.5">
              <div
                v-for="r in runs[s.id]"
                :key="r.id"
                class="flex items-start gap-3 rounded-lg bg-canvas px-3 py-2 text-[12px]"
              >
                <span :class="statusClass(r.status)">{{ statusLabel(r.status) }}</span>
                <span class="shrink-0 text-muted">{{ r.started_at }}</span>
                <span class="shrink-0 text-muted">{{ (r.duration_ms / 1000).toFixed(1) }}s</span>
                <span v-if="r.notified" class="shrink-0 text-ok">已推送</span>
                <span class="min-w-0 flex-1 break-all text-muted">{{ r.message }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

  </PageShell>
</template>
