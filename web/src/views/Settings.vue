<script setup>
import { ref, computed, onMounted } from 'vue'
import { api } from '../api.js'
import { useToast } from '../utils/toast.js'
import PageShell from '../components/PageShell.vue'

const { toast, notify } = useToast()

/** 几个页签共用一页：都是「配一次、之后不用管」的设置，分开成多个路由反而割裂 */
const tab = ref('ai')
const TABS = [
  { key: 'ai', label: 'AI 模型' },
  { key: 'publish', label: '发布通道' },
  { key: 'lark', label: '知识库归档' },
  { key: 'backup', label: '数据备份' }
]

const TAB_META = {
  ai: {
    title: 'AI 模型设置',
    desc: '四步走：填地址 → 拉清单 → 选模型 → 测试通过再确认。配置写在页面上，不写死在代码里。',
    step: 'FR-15'
  },
  publish: {
    title: '发布通道设置',
    desc: '填公众号凭据，保存即生效，不用重启。凭据只存本机文件，不入库、也不随备份带走。',
    step: 'FR-06b'
  },
  lark: {
    title: '知识库归档设置',
    desc: '填飞书自建应用凭据与归档落点。归档是手动触发的单向写入，不做定时自动——它会把成稿正文送到飞书云端。',
    step: 'FR-20'
  },
  backup: {
    title: '数据备份设置',
    desc: '所有历史热点、稿件、账号指标都在那一个 db 文件里。本地备份不够 —— 跟数据同盘同目录，一起丢。这里配一份到别的盘。',
    step: 'FR-18'
  }
}

const form = ref({ base_url: '', api_key: '', model_draft: '', model_diagnose: '' })
const presets = ref([])

// ---- 发布通道（公众号） ----
const pub = ref({
  wechat_app_id: '',
  wechat_app_secret: '',
  wechat_thumb_media_id: '',
  wechat_article_type: 'news'
})
const pubMask = ref('')
const pubConfigured = ref(false)
const pubSources = ref({})
const pubChannel = ref(null)
const pubSaving = ref(false)
const pubTesting = ref(false)
const pubTest = ref(null)

/** 某项来源为 env 时给一句提示：否则用户改了页面却发现还在用环境变量 */
const fromEnv = (k) => pubSources.value?.[k] === 'env'

async function loadPublish() {
  try {
    const { data } = await api.getPublishSettings()
    pub.value = {
      wechat_app_id: data.wechat_app_id || '',
      wechat_app_secret: '',
      wechat_thumb_media_id: data.wechat_thumb_media_id || '',
      wechat_article_type: data.wechat_article_type || 'news'
    }
    pubMask.value = data.wechat_app_secret_masked || ''
    pubConfigured.value = data.configured
    pubSources.value = data.sources || {}
    pubChannel.value = data.channels || null
  } catch (e) {
    notify(`加载发布配置失败：${e.message}`, 'error')
  }
}

async function savePublish() {
  pubSaving.value = true
  pubTest.value = null
  try {
    const { data, message } = await api.savePublishSettings(pub.value)
    pubMask.value = data.wechat_app_secret_masked || ''
    pubConfigured.value = data.configured
    pubSources.value = data.sources || {}
    pubChannel.value = data.channels || null
    pub.value.wechat_app_secret = ''
    notify(message || '已保存')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    pubSaving.value = false
  }
}

/** 先落盘再测：否则测的是旧凭据，改成对的也报失败 */
async function testPublish() {
  pubTesting.value = true
  pubTest.value = null
  try {
    const { data } = await api.testPublishSettings(pub.value)
    pubTest.value = data
    pub.value.wechat_app_secret = ''
    pubMask.value = (await api.getPublishSettings()).data.wechat_app_secret_masked || pubMask.value
    notify(data.success ? '连接成功' : `连接失败：${data.error}`, data.success ? 'ok' : 'error')
  } catch (e) {
    pubTest.value = { success: false, error: e.message }
    notify(`测试失败：${e.message}`, 'error')
  } finally {
    pubTesting.value = false
  }
}

/* ---------------- 知识库归档（飞书） ---------------- */
const lark = ref({
  app_id: '',
  app_secret: '',
  target: 'wiki',
  space_id: '',
  parent_node_token: '',
  folder_token: ''
})
const larkMask = ref('')
const larkConfigured = ref(false)
const larkTargetReady = ref(false)
const larkSaving = ref(false)
const larkTesting = ref(false)
const larkTest = ref(null)

async function loadLark() {
  try {
    const { data } = await api.getLarkSettings()
    lark.value = {
      app_id: data.app_id || '',
      app_secret: '',
      target: data.target || 'wiki',
      space_id: data.space_id || '',
      parent_node_token: data.parent_node_token || '',
      folder_token: data.folder_token || ''
    }
    larkMask.value = data.app_secret_masked || ''
    larkConfigured.value = data.configured
    larkTargetReady.value = data.targetReady
  } catch (e) {
    notify(`加载归档配置失败：${e.message}`, 'error')
  }
}

async function saveLark() {
  larkSaving.value = true
  larkTest.value = null
  try {
    const { data, message } = await api.saveLarkSettings(lark.value)
    larkMask.value = data.app_secret_masked || ''
    larkConfigured.value = data.configured
    larkTargetReady.value = data.targetReady
    lark.value.app_secret = ''
    notify(message || '已保存')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    larkSaving.value = false
  }
}

async function testLark() {
  larkTesting.value = true
  larkTest.value = null
  try {
    const { data } = await api.testLarkSettings(lark.value)
    larkTest.value = data
    lark.value.app_secret = ''
    const fresh = (await api.getLarkSettings()).data
    larkMask.value = fresh.app_secret_masked || larkMask.value
    larkConfigured.value = fresh.configured
    larkTargetReady.value = fresh.targetReady
    notify(data.success ? '连接成功' : `连接失败：${data.error}`, data.success ? 'ok' : 'error')
  } catch (e) {
    larkTest.value = { success: false, error: e.message }
    notify(`测试失败：${e.message}`, 'error')
  } finally {
    larkTesting.value = false
  }
}

async function clearPublishSecret() {
  try {
    const { data } = await api.savePublishSettings({ clear_secret: true })
    pubMask.value = ''
    pubConfigured.value = data.configured
    pub.value.wechat_app_secret = ''
    pubTest.value = null
    notify('已清除 AppSecret')
  } catch (e) {
    notify(`清除失败：${e.message}`, 'error')
  }
}

/**
 * 下拉里「自定义」的哨兵值。它不是真实服务商，只用来表示
 * 「这条地址不来自任何预设，是用户自己填的」这种状态。
 */
const CUSTOM = '__custom__'
const CUSTOM_NOTE = '自定义：填一个 OpenAI 兼容的服务地址，保存后从清单里选模型'
const selectedPreset = ref('')

const mask = ref('')
const configured = ref(false)
const localMode = ref(false)

const modelOptions = ref([])
const modelNotes = ref({})
const modelsLoaded = ref(false)

const saving = ref(false)
const pulling = ref(false)
const testing = ref(false)
const presetNote = ref('')

// 每个被选中的模型各自一条测试结论
const testResults = ref({})

const PROTOCOL_MAP = [
  { match: /^gpt-/, label: 'Responses 协议', usable: false },
  { match: /^claude-/, label: 'Anthropic 协议', usable: false },
  { match: /^gemini-/, label: 'Google 协议', usable: false },
  { match: /^jev-/, label: 'Jev 决策协议（不生成文本）', usable: false },
  { match: /.*/, label: 'OpenAI 兼容', usable: true }
]

function modelInfo(id) {
  if (!id) return { label: '', usable: true }
  const hit = PROTOCOL_MAP.find((p) => p.match.test(id))
  return { label: hit.label, usable: hit.usable }
}

/** 需要单独测试的模型（诊断留空则复用成稿，只测一次） */
const modelsToTest = computed(() => {
  const list = [form.value.model_draft, form.value.model_diagnose || form.value.model_draft]
  return [...new Set(list.filter(Boolean))]
})

function resetTests() {
  testResults.value = {}
}

const allTestedOk = computed(
  () =>
    modelsToTest.value.length > 0 &&
    modelsToTest.value.every((m) => testResults.value[m]?.success === true)
)

async function load() {
  try {
    const { data } = await api.getAiSettings()
    presets.value = data.presets || []
    form.value = {
      base_url: data.base_url || '',
      api_key: '',
      model_draft: data.model_draft || '',
      model_diagnose: data.model_diagnose || ''
    }
    mask.value = data.api_key_masked || ''
    configured.value = data.configured
    localMode.value = data.needs_key === false
    // 回填下拉选中项：按已存的地址反查，认不出来就落到「自定义」
    selectedPreset.value = matchPreset(form.value.base_url)
    if (data.configured) pullModels(false)
  } catch (e) {
    notify(`加载失败：${e.message}`, 'error')
  }
}

/** 比 URL 时忽略尾部斜杠与大小写，否则「/v1」和「/v1/」会被当成两家 */
function sameUrl(a, b) {
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b) && norm(a) !== ''
}

/** 拿库里存的地址反查是哪家预设；查不到就是自定义 */
function matchPreset(baseUrl) {
  if (!baseUrl) return ''
  const hit = presets.value.find((p) => sameUrl(p.base_url, baseUrl))
  return hit ? hit.label : CUSTOM
}

function resetModelState() {
  modelsLoaded.value = false
  modelOptions.value = []
  testResults.value = {}
}

function applyPreset(p) {
  selectedPreset.value = p.label
  form.value.base_url = p.base_url
  form.value.model_draft = p.model_draft
  form.value.model_diagnose = p.model_diagnose
  presetNote.value = p.note || ''
  resetModelState()
}

/**
 * 自定义：先把预设带出来的地址与模型清空，让用户自己填。
 * 模型名是先验知识，这里不猜——填完地址拉清单，从清单里选。
 */
function applyCustom() {
  selectedPreset.value = CUSTOM
  form.value.base_url = ''
  form.value.model_draft = ''
  form.value.model_diagnose = ''
  presetNote.value = CUSTOM_NOTE
  resetModelState()
}

/**
 * 用户手改地址后，下拉要跟着说实话：地址仍属于某家预设就选它，
 * 改成别的就落到「自定义」。否则会出现「下拉写着 DeepSeek、地址却是别家」。
 * 只改选中项与提示，不动用户已经填好的字段。
 */
function syncPresetFromUrl(url) {
  // 显式接住输入值：@input 与 v-model 绑在同一事件上，不宜假设哪个先跑
  const next = matchPreset(url ?? form.value.base_url)
  if (next === selectedPreset.value) return
  selectedPreset.value = next
  const p = presets.value.find((x) => x.label === next)
  presetNote.value = p ? p.note || '' : next === CUSTOM ? CUSTOM_NOTE : ''
}

function onPresetChange() {
  if (selectedPreset.value === CUSTOM) {
    applyCustom()
    return
  }
  const p = presets.value.find((x) => x.label === selectedPreset.value)
  if (p) applyPreset(p)
}

/** 第 1 步：地址与 Key 先落盘，否则后端没凭据去拉清单 */
async function saveAndPull() {
  saving.value = true
  try {
    const { data } = await api.saveAiSettings(form.value)
    mask.value = data.api_key_masked
    configured.value = data.configured
    localMode.value = data.needs_key === false
    form.value.api_key = ''
    await pullModels(true)
    notify(modelsLoaded.value ? '已保存，模型清单已拉取' : '已保存，但拉取清单失败')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    saving.value = false
  }
}

/** 第 2 步：拉真实清单，只有拉到之后才允许选 */
async function pullModels(force = false) {
  pulling.value = true
  try {
    const { data } = await api.getAiModels(force)
    modelOptions.value = data.models || []
    modelNotes.value = data.notes || {}
    modelsLoaded.value = modelOptions.value.length > 0
    // 自定义模式下用户不可能预先知道模型名，拉到清单后先替他落一个，
    // 否则「成稿模型」会是个空下拉，卡在第 2 步
    if (!form.value.model_draft && modelOptions.value.length) {
      form.value.model_draft = modelOptions.value[0]
    }
    if (!modelsLoaded.value) notify('服务端返回了空清单', 'error')
  } catch (e) {
    modelsLoaded.value = false
    notify(`拉取模型列表失败：${e.message}`, 'error')
  } finally {
    pulling.value = false
  }
}

/** 第 3 步：逐个测所选模型，测不通就不让确认 */
async function testSelected() {
  testing.value = true
  testResults.value = {}
  for (const m of modelsToTest.value) {
    try {
      const { data } = await api.testAiSettings({ model: m })
      testResults.value[m] = data
    } catch (e) {
      testResults.value[m] = { success: false, error: e.message }
    }
  }
  testing.value = false
}

/** 第 4 步：测试通过后才确认写入 */
async function confirm() {
  saving.value = true
  try {
    const { data } = await api.saveAiSettings({
      base_url: form.value.base_url,
      model_draft: form.value.model_draft,
      model_diagnose: form.value.model_diagnose
    })
    configured.value = data.configured
    mask.value = data.api_key_masked || mask.value
    notify('已确认使用该模型')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    saving.value = false
  }
}

async function clearKey() {
  try {
    const { data } = await api.saveAiSettings({ clear_key: true })
    mask.value = ''
    configured.value = data.configured
    form.value.api_key = ''
    modelsLoaded.value = false
    modelOptions.value = []
    testResults.value = {}
    notify('已清除 API Key')
  } catch (e) {
    notify(`清除失败：${e.message}`, 'error')
  }
}

/* ---------------- 数据备份 ---------------- *
 * 这一屏存在的理由：备份此前**只在服务启动时顺手做一次**，页面上没有任何入口
 * 也没有任何状态显示 —— 服务停几天就断几天，而且没人看得出来。
 * 所以这里要解决的是「看得见」，备份本身早就有了。
 */
const backup = ref(null)
const backupBusy = ref(false)
const backupResult = ref(null)
const offsiteDraft = ref('')
const offsiteBusy = ref(false)

const backupStale = computed(() => backup.value?.stale !== false)
const ageText = (d) => (d === null || d === undefined ? '从未备份' : d === 0 ? '今天' : `${d} 天前`)

function fmtTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function loadBackup() {
  try {
    const { data } = await api.getBackup()
    backup.value = data
  } catch (e) {
    notify(`加载备份状态失败：${e.message}`, 'error')
  }
}

async function runBackupNow(force = false) {
  backupBusy.value = true
  backupResult.value = null
  try {
    const { data } = await api.runBackup(force)
    backupResult.value = data
    await loadBackup()
    const bad = (data.offsite || []).filter((x) => !x.ok)
    if (data.skipped) {
      notify('今天已经备份过了（要重来一次点「强制重新备份」）')
    } else {
      notify(`已备份 ${(data.size / 1024 / 1024).toFixed(2)}MB`)
    }
    if (bad.length) {
      notify(`异地同步失败 ${bad.length} 个：${bad.map((x) => x.error).join('；')}`, 'error')
    }
  } catch (e) {
    notify(`备份失败：${e.message}`, 'error')
  } finally {
    backupBusy.value = false
  }
}

async function saveOffsite(list, { ensure = false } = {}) {
  offsiteBusy.value = true
  try {
    const { data } = await api.saveBackupOffsite({ offsite: list, ensure })
    if (data.created?.length) notify(`已创建目录：${data.created.join('、')}`)
    await loadBackup()
    if (!data.synced) notify('目录已保存，但这次同步没成，看下面那条目录的状态', 'error')
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    offsiteBusy.value = false
  }
}

/** ensure=false 时不代建目录：路径打错了就该明确报错，静默在盘根底下建出空目录更糟 */
async function addOffsite() {
  const dir = offsiteDraft.value.trim()
  if (!dir) return
  await saveOffsite([...(backup.value?.offsite?.map((o) => o.dir) || []), dir])
  offsiteDraft.value = ''
}

async function removeOffsite(dir) {
  await saveOffsite((backup.value?.offsite?.map((o) => o.dir) || []).filter((d) => d !== dir))
}

async function ensureOffsite(dir) {
  await saveOffsite([...(backup.value?.offsite?.map((o) => o.dir) || []), dir], { ensure: true })
}

onMounted(() => {
  load()
  loadPublish()
  loadLark()
  loadBackup()
})
</script>

<template>
  <PageShell
    :title="TAB_META[tab].title"
    :desc="TAB_META[tab].desc"
    :step="TAB_META[tab].step"
  >
    <div class="mb-4 flex gap-2">
      <button
        v-for="t in TABS"
        :key="t.key"
        class="rounded-lg px-3 py-1.5 text-[13px] transition"
        :class="
          tab === t.key
            ? 'bg-brand-ink text-white'
            : 'border border-line text-muted hover:border-brand hover:text-brand-ink'
        "
        @click="tab = t.key"
      >
        {{ t.label }}
      </button>
    </div>

    <div v-if="tab === 'ai'" class="max-w-2xl rounded-xl border border-line bg-white p-5">
      <!-- 步骤 1 -->
      <div class="mb-5">
        <p class="mb-2 text-[13px] font-medium">
          <span class="mr-1 rounded bg-brand/10 px-1.5 py-0.5 text-[12px] text-brand-ink">1</span>
          接口地址与密钥
        </p>
        <div class="mb-3">
          <label for="cfg-preset" class="mb-1 block text-[12px] text-muted">服务商</label>
          <select
            id="cfg-preset"
            v-model="selectedPreset"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
            @change="onPresetChange"
          >
            <option value="" disabled>选择服务商…</option>
            <option v-for="p in presets" :key="p.label" :value="p.label">{{ p.label }}</option>
            <option :value="CUSTOM">自定义（自己填地址）</option>
          </select>
        </div>
        <p v-if="presetNote" class="mb-2 text-[12px] text-brand-ink">{{ presetNote }}</p>

        <div class="flex flex-col gap-3">
          <div>
            <label for="cfg-base-url" class="mb-1 block text-[12px] text-muted">Base URL</label>
            <input
              id="cfg-base-url"
              v-model="form.base_url"
              placeholder="https://xxx/v1"
              class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
              @input="syncPresetFromUrl($event.target.value)"
            />
          </div>
          <div>
            <label for="cfg-api-key" class="mb-1 block text-[12px] text-muted">API Key</label>
            <div class="flex gap-2">
              <input
                id="cfg-api-key"
                v-model="form.api_key"
                type="password"
                :placeholder="mask ? `已保存（${mask}），留空则不修改` : 'sk-...'"
                class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
              />
              <button
                v-if="mask"
                class="shrink-0 rounded-lg border border-line px-3 text-[12px] text-muted hover:border-danger hover:text-danger"
                @click="clearKey"
              >
                清除
              </button>
            </div>
            <p class="mt-1 text-[12px] text-muted">
              {{ localMode ? '本地 Ollama 无需 Key，留空即可' : '仅存本机 data/ai-config.json，不入库、不回发明文' }}
            </p>
          </div>
        </div>

        <button
          class="mt-3 rounded-lg bg-brand-ink px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="saving || pulling"
          @click="saveAndPull"
        >
          {{ saving || pulling ? '处理中…' : '保存并拉取模型清单' }}
        </button>
      </div>

      <!-- 步骤 2 & 3 -->
      <div class="mb-5 rounded-lg border border-line p-4">
        <p class="mb-3 text-[13px] font-medium">
          <span class="mr-1 rounded bg-brand/10 px-1.5 py-0.5 text-[12px] text-brand-ink">2</span>
          从清单里选模型
        </p>

        <p v-if="!modelsLoaded" class="py-3 text-[12px] text-muted">
          还没拉到清单。先在上方填好地址与 Key，点「保存并拉取模型清单」。
        </p>

        <template v-else>
          <div class="flex flex-col gap-3">
            <div>
              <label for="cfg-model-draft" class="mb-1 block text-[12px] text-muted">成稿模型（成稿 / 选题建议）</label>
              <select
                id="cfg-model-draft"
                v-model="form.model_draft"
                class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
                @change="resetTests"
              >
                <option v-if="!modelOptions.includes(form.model_draft)" value="" disabled>
                  请选择模型
                </option>
                <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
              </select>
              <p v-if="modelNotes[form.model_draft]" class="mt-1 text-[12px] text-warn">
                {{ modelNotes[form.model_draft] }}
              </p>
              <p
                v-else-if="!modelInfo(form.model_draft).usable"
                class="mt-1 text-[12px] text-danger"
              >
                该模型走 {{ modelInfo(form.model_draft).label }}，本项目暂不支持
              </p>
            </div>

            <div>
              <label for="cfg-model-diagnose" class="mb-1 block text-[12px] text-muted">诊断模型（留空则复用成稿模型）</label>
              <select
                id="cfg-model-diagnose"
                v-model="form.model_diagnose"
                class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
                @change="resetTests"
              >
                <option value="">（复用成稿模型）</option>
                <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
              </select>
              <p v-if="modelNotes[form.model_diagnose]" class="mt-1 text-[12px] text-warn">
                {{ modelNotes[form.model_diagnose] }}
              </p>
            </div>
          </div>

          <button
            class="mt-3 rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
            :disabled="testing || !modelsToTest.length"
            @click="testSelected"
          >
            {{ testing ? '测试中…' : '测试所选模型' }}
          </button>

          <div v-if="Object.keys(testResults).length" class="mt-3 flex flex-col gap-2">
            <div
              v-for="(r, m) in testResults"
              :key="m"
              class="rounded-lg border px-3 py-2 text-[12px]"
              :class="r.success ? 'border-ok/40 bg-ok/5 text-ok' : 'border-danger/40 bg-danger/5 text-danger'"
            >
              <template v-if="r.success">
                {{ m }} · 连通 · {{ r.costMs }}ms
                <span v-if="r.reply" class="text-muted"> · 回复「{{ r.reply }}」</span>
              </template>
              <template v-else>{{ m }} · {{ r.error }}</template>
            </div>
          </div>
        </template>
      </div>

      <!-- 步骤 4 -->
      <div class="flex items-center gap-3">
        <button
          class="rounded-lg bg-brand-ink px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="saving || !allTestedOk"
          @click="confirm"
        >
          {{ saving ? '保存中' : '确认使用' }}
        </button>
        <span
          class="rounded-md px-2 py-1 text-[12px]"
          :class="configured ? 'bg-ok/10 text-ok' : 'bg-warn/10 text-warn'"
        >
          {{ configured ? '已配置' : '未配置 · AI 功能暂不可用' }}
        </span>
        <span v-if="!allTestedOk" class="text-[12px] text-muted">需先测试通过才能确认</span>
      </div>

    </div>

    <!-- 发布通道：公众号 -->
    <div v-else-if="tab === 'publish'" class="max-w-2xl rounded-xl border border-line bg-white p-5">
      <div class="mb-4 flex items-center justify-between">
        <p class="text-[13px] font-medium">微信公众号</p>
        <span
          class="rounded-md px-2 py-1 text-[12px]"
          :class="pubConfigured ? 'bg-ok/10 text-ok' : 'bg-warn/10 text-warn'"
        >
          {{ pubConfigured ? '已配置 · 发布通道开启' : '未配置 · 发布通道关闭' }}
        </span>
      </div>

      <div class="flex flex-col gap-3">
        <div>
          <label for="pub-appid" class="mb-1 block text-[12px] text-muted">AppID</label>
          <input
            id="pub-appid"
            v-model="pub.wechat_app_id"
            placeholder="wx..."
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
          <p v-if="fromEnv('appId')" class="mt-1 text-[12px] text-warn">
            当前来自环境变量 WECHAT_APPID；在上方填写后以页面为准
          </p>
        </div>

        <div>
          <label for="pub-secret" class="mb-1 block text-[12px] text-muted">AppSecret</label>
          <div class="flex gap-2">
            <input
              id="pub-secret"
              v-model="pub.wechat_app_secret"
              type="password"
              :placeholder="pubMask ? `已保存（${pubMask}），留空则不修改` : '公众号后台的 AppSecret'"
              class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
            />
            <button
              v-if="pubMask"
              class="shrink-0 rounded-lg border border-line px-3 text-[12px] text-muted hover:border-danger hover:text-danger"
              @click="clearPublishSecret"
            >
              清除
            </button>
          </div>
          <p class="mt-1 text-[12px] text-muted">
            仅存本机 data/publish-config.json，不入库、不回发明文、不随备份带走
          </p>
          <p v-if="fromEnv('appSecret')" class="mt-1 text-[12px] text-warn">
            当前来自环境变量 WECHAT_APPSECRET；在上方填写后以页面为准
          </p>
        </div>

        <div>
          <label for="pub-type" class="mb-1 block text-[12px] text-muted">消息类型</label>
          <select
            id="pub-type"
            v-model="pub.wechat_article_type"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          >
            <option value="news">图文消息（正文 HTML）</option>
            <option value="newspic">图片消息（贴图，无正文位）</option>
          </select>
        </div>

        <div>
          <label for="pub-thumb" class="mb-1 block text-[12px] text-muted">
            封面素材 media_id（选填）
          </label>
          <input
            id="pub-thumb"
            v-model="pub.wechat_thumb_media_id"
            placeholder="不填则用发布时的第一张图当封面"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
        </div>
      </div>

      <div class="mt-4 flex items-center gap-3">
        <button
          class="rounded-lg bg-brand-ink px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="pubSaving"
          @click="savePublish"
        >
          {{ pubSaving ? '保存中' : '保存' }}
        </button>
        <button
          class="rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
          :disabled="pubTesting || !pubConfigured"
          @click="testPublish"
        >
          {{ pubTesting ? '测试中…' : '测试连接' }}
        </button>
        <span v-if="!pubConfigured" class="text-[12px] text-muted">填完 AppID 与 AppSecret 才能测</span>
      </div>

      <!-- 资质说明：不是代码问题，说清楚免得用户以为填了就能发 -->
      <div v-if="pubChannel && pubChannel.status === 'blocked'" class="mt-4 rounded-lg border border-warn/40 bg-warn/5 p-3">
        <p class="text-[12px] text-warn">{{ pubChannel.blocker }}</p>
        <ul v-if="pubChannel.todo?.length" class="mt-2 flex flex-col gap-1">
          <li v-for="(t, i) in pubChannel.todo" :key="i" class="text-[12px] text-muted">· {{ t }}</li>
        </ul>
      </div>
      <p v-else-if="pubChannel" class="mt-4 text-[12px] text-muted">{{ pubChannel.note }}</p>

    </div>

    <!-- 知识库归档 -->
    <div v-else-if="tab === 'lark'" class="max-w-2xl rounded-xl border border-line bg-white p-5">
      <div class="mb-4 rounded-lg border border-warn/40 bg-warn/5 p-3">
        <p class="text-[12px] text-warn">
          归档会把成稿正文写到飞书云端。织流一向是「数据默认不出本机」，所以这一步
          <strong>只在你在发布页手动点「归档」时才发生</strong>，不会自动跑。
        </p>
      </div>

      <div class="flex flex-col gap-3">
        <div>
          <label for="lark-appid" class="mb-1 block text-[12px] text-muted">App ID</label>
          <input
            id="lark-appid"
            v-model="lark.app_id"
            placeholder="cli_xxxxxxxx"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
        </div>
        <div>
          <label for="lark-secret" class="mb-1 block text-[12px] text-muted">App Secret</label>
          <input
            id="lark-secret"
            v-model="lark.app_secret"
            type="password"
            :placeholder="larkMask ? `已保存（${larkMask}），留空则不修改` : '开放平台 → 凭证与基础信息'"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
          <p class="mt-1 text-[12px] text-muted">
            仅存本机 data/lark-config.json，不入库、不随备份带走
          </p>
        </div>

        <div>
          <label for="lark-target" class="mb-1 block text-[12px] text-muted">归档落点</label>
          <select
            id="lark-target"
            v-model="lark.target"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          >
            <option value="wiki">知识库节点（推荐）</option>
            <option value="folder">云文档文件夹（知识库走不通时的退路）</option>
          </select>
        </div>

        <div v-if="lark.target === 'wiki'">
          <label for="lark-space" class="mb-1 block text-[12px] text-muted">知识空间 ID（space_id）</label>
          <input
            id="lark-space"
            v-model="lark.space_id"
            placeholder="测试连接成功后从下面的列表里挑"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
        </div>
        <div v-if="lark.target === 'wiki'">
          <label for="lark-parent" class="mb-1 block text-[12px] text-muted">
            父节点 token（选填，留空则放在根目录）
          </label>
          <input
            id="lark-parent"
            v-model="lark.parent_node_token"
            placeholder="wikcnXXXX，不填就归到知识库根目录"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
        </div>
        <div v-else>
          <label for="lark-folder" class="mb-1 block text-[12px] text-muted">文件夹 token</label>
          <input
            id="lark-folder"
            v-model="lark.folder_token"
            placeholder="云文档文件夹 URL 末尾那段"
            class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
          />
        </div>
      </div>

      <div class="mt-4 flex items-center gap-3">
        <button
          class="rounded-lg bg-brand-ink px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="larkSaving"
          @click="saveLark"
        >
          {{ larkSaving ? '保存中' : '保存' }}
        </button>
        <button
          class="rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
          :disabled="larkTesting || !larkConfigured"
          @click="testLark"
        >
          {{ larkTesting ? '测试中…' : '测试连接' }}
        </button>
        <span v-if="!larkConfigured" class="text-[12px] text-muted">填完 App ID 与 App Secret 才能测</span>
        <span v-else-if="!larkTargetReady" class="text-[12px] text-warn">
          凭据有了，但落点还没填，发布页的归档按钮不会出现
        </span>
      </div>

      <div v-if="larkTest" class="mt-4 rounded-lg border border-line bg-bg p-3">
        <p v-if="larkTest.success" class="text-[12px] text-ok">连接成功</p>
        <p v-else class="text-[12px] text-danger">{{ larkTest.error }}</p>

        <template v-if="larkTest.success">
          <p v-if="larkTest.hint" class="mt-2 text-[12px] text-warn">{{ larkTest.hint }}</p>
          <p class="mt-2 text-[12px] text-muted">可见的知识空间（点一下填进上面）：</p>
          <ul v-if="larkTest.spaces?.length" class="mt-1 flex flex-col gap-1">
            <li v-for="s in larkTest.spaces" :key="s.space_id">
              <button
                class="text-[12px] text-brand-ink hover:underline"
                @click="lark.space_id = s.space_id"
              >
                {{ s.name }} · {{ s.space_id }}
              </button>
            </li>
          </ul>
          <p v-else class="mt-1 text-[12px] text-warn">
            一个空间都列不出来：应用多半还没被加进任何知识库
          </p>
        </template>
      </div>

      <!-- 权限清单：这不是代码问题，写清楚免得用户以为填了就能用 -->
      <div class="mt-4 rounded-lg border border-line bg-bg p-3">
        <p class="text-[12px] font-medium">开放平台要做的四件事</p>
        <ol class="mt-2 flex flex-col gap-1 text-[12px] text-muted">
          <li>1. open.feishu.cn 创建「企业自建应用」（个人账号也能建，发布无需审核）</li>
          <li>2. 权限管理里开通：wiki:node:create、wiki:space:read、docx:document:create、docx:document:write_only</li>
          <li>3. 版本管理与发布 → 创建版本并发布</li>
          <li>4. 飞书里打开目标知识库 → 设置 → 成员，把这个应用（或含它的群组）加为成员</li>
        </ol>
        <p class="mt-2 text-[12px] text-warn">
          第 4 步最容易漏：只给了 scope 不给成员身份，建节点会直接 permission_denied。
        </p>
      </div>

    </div>

    <div v-else class="max-w-2xl rounded-xl border border-line bg-white p-5">

      <!--
        缺份告警要放在最上面。备份这种东西唯一的失效方式是「静默停掉」：
        没有报错、没有异常，只是你以为它有，等真要恢复才发现是上周的。
      -->
      <div v-if="backupStale" class="mb-5 rounded-lg border border-line bg-bg p-3">
        <p class="text-[13px] font-medium text-danger">
          {{ backup?.latest ? `上次备份是 ${ageText(backup.latest_days)}` : '还没有任何备份' }}
        </p>
        <p class="mt-1 text-[12px] text-muted">
          服务只在启动时自动备份一次，之后没再跑过。这不是故障，但也意味着这几天写进去的东西没有任何副本。
        </p>
      </div>

      <!-- 本地备份 -->
      <div class="mb-5">
        <p class="mb-2 text-[13px] font-medium">本地备份</p>
        <dl class="rounded-lg border border-line bg-bg p-3 text-[12px]">
          <div class="flex justify-between py-1">
            <dt class="text-muted">最新一份</dt>
            <dd>{{ backup?.latest || '—' }}</dd>
          </div>
          <div class="flex justify-between py-1">
            <dt class="text-muted">备份时间</dt>
            <dd>{{ ageText(backup?.latest_days) }} · {{ fmtTime(backup?.latest_at) }}</dd>
          </div>
          <div class="flex justify-between py-1">
            <dt class="text-muted">已保留</dt>
            <dd>{{ backup?.count ?? 0 }} 份（上限 {{ backup?.keep ?? 7 }} 份）</dd>
          </div>
          <div class="flex justify-between py-1">
            <dt class="shrink-0 text-muted">目录</dt>
            <dd class="ml-4 break-all text-right">{{ backup?.dir || '—' }}</dd>
          </div>
        </dl>
        <div class="mt-3 flex items-center gap-2">
          <button
            class="rounded-lg bg-brand px-4 py-2 text-[13px] text-white disabled:opacity-50"
            :disabled="backupBusy"
            @click="runBackupNow(false)"
          >
            {{ backupBusy ? '备份中…' : '立即备份' }}
          </button>
          <button
            class="rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
            :disabled="backupBusy"
            @click="runBackupNow(true)"
          >
            强制重新备份
          </button>
          <span v-if="backupResult?.skipped" class="text-[12px] text-muted">
            今天是同一份，覆盖了一次
          </span>
        </div>
        <p v-if="backupResult && !backupResult.ok" class="mt-2 text-[12px] text-danger">
          {{ backupResult.error }}
        </p>
      </div>

      <!-- 异地目录 -->
      <div class="mb-5">
        <p class="mb-1 text-[13px] font-medium">异地目录</p>
        <p class="mb-3 text-[12px] text-muted">
          每次本地备份完自动复制一份过去。目录必须在数据所在的 <span class="text-brand-ink">D</span> 盘之外 ——
          同盘的另一条路径挡不住磁盘故障和一次误删。
        </p>

        <ul v-if="backup?.offsite?.length" class="mb-3 flex flex-col gap-2">
          <li
            v-for="o in backup.offsite"
            :key="o.dir"
            class="rounded-lg border border-line p-3"
          >
            <div class="flex items-start justify-between gap-3">
              <p class="break-all text-[12px]">{{ o.dir }}</p>
              <button
                class="shrink-0 rounded border border-line px-2 py-0.5 text-[12px] hover:border-brand hover:text-brand-ink"
                @click="removeOffsite(o.dir)"
              >
                移除
              </button>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
              <span v-if="o.error" class="text-danger">{{ o.error }}</span>
              <template v-else>
                <span class="text-ok">已同步</span>
                <span class="text-muted">{{ ageText(o.latest_days) }}</span>
                <span v-if="o.size" class="text-muted">{{ (o.size / 1024 / 1024).toFixed(2) }}MB</span>
              </template>
              <button
                v-if="o.error === '目录不存在'"
                class="text-brand-ink hover:underline"
                @click="ensureOffsite(o.dir)"
              >
                帮我建这个目录
              </button>
            </div>
          </li>
        </ul>
        <p v-else class="mb-3 text-[12px] text-warn">
          还没配异地目录，现在只有本地一份。
        </p>

        <div class="flex items-center gap-2">
          <input
            v-model="offsiteDraft"
            class="flex-1 rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
            placeholder="例如 E:\织流备份"
            @keyup.enter="addOffsite"
          />
          <button
            class="rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand-ink disabled:opacity-50"
            :disabled="offsiteBusy || !offsiteDraft.trim()"
            @click="addOffsite"
          >
            {{ offsiteBusy ? '处理中…' : '添加' }}
          </button>
        </div>
      </div>

      <!-- 为什么：不写清楚，用户会以为多余 -->
      <div class="rounded-lg border border-line bg-bg p-3">
        <p class="text-[12px] font-medium">三条约定</p>
        <ol class="mt-2 flex flex-col gap-1 text-[12px] text-muted">
          <li>1. 备份用 VACUUM INTO 产出，不带 WAL —— 任何时候都是一份能直接打开的完整库</li>
          <li>2. 同一天只保留一份，按文件名轮转，不会被重复启动冲掉前几天</li>
          <li>3. 写到一半断开会在目标里留 <span class="text-brand-ink">.tmp</span> 而不会顶替有效备份 —— 半截备份比没备份更危险，因为它会说谎</li>
        </ol>
      </div>

    </div>
  </PageShell>
</template>
