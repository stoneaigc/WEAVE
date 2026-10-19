<script setup>
import { ref, computed, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'

const form = ref({ base_url: '', api_key: '', model_draft: '', model_diagnose: '' })
const presets = ref([])
const mask = ref('')
const configured = ref(false)
const localMode = ref(false)

const modelOptions = ref([])
const modelNotes = ref({})
const modelsLoaded = ref(false)

const saving = ref(false)
const pulling = ref(false)
const testing = ref(false)
const toast = ref('')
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
    if (data.configured) pullModels(false)
  } catch (e) {
    toast.value = `加载失败：${e.message}`
  }
}

function applyPreset(p) {
  form.value.base_url = p.base_url
  form.value.model_draft = p.model_draft
  form.value.model_diagnose = p.model_diagnose
  presetNote.value = p.note || ''
  modelsLoaded.value = false
  modelOptions.value = []
  testResults.value = {}
}

/** 第 1 步：地址与 Key 先落盘，否则后端没凭据去拉清单 */
async function saveAndPull() {
  saving.value = true
  toast.value = ''
  try {
    const { data } = await api.saveAiSettings(form.value)
    mask.value = data.api_key_masked
    configured.value = data.configured
    localMode.value = data.needs_key === false
    form.value.api_key = ''
    await pullModels(true)
    toast.value = modelsLoaded.value ? '已保存，模型清单已拉取' : '已保存，但拉取清单失败'
  } catch (e) {
    toast.value = `保存失败：${e.message}`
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
    if (!modelsLoaded.value) toast.value = '服务端返回了空清单'
  } catch (e) {
    modelsLoaded.value = false
    toast.value = `拉取模型列表失败：${e.message}`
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
    toast.value = '已确认使用该模型'
  } catch (e) {
    toast.value = `保存失败：${e.message}`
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
    toast.value = '已清除 API Key'
  } catch (e) {
    toast.value = `清除失败：${e.message}`
  }
}

onMounted(load)
</script>

<template>
  <PageShell
    title="AI 模型设置"
    desc="四步走：填地址 → 拉清单 → 选模型 → 测试通过再确认。配置写在页面上，不写死在代码里。"
    step="FR-15"
  >
    <div class="max-w-2xl rounded-xl border border-line bg-white p-5">
      <!-- 步骤 1 -->
      <div class="mb-5">
        <p class="mb-2 text-[13px] font-medium">
          <span class="mr-1 rounded bg-brand/10 px-1.5 py-0.5 text-[11px] text-brand">1</span>
          接口地址与密钥
        </p>
        <div class="mb-2 flex flex-wrap gap-2">
          <button
            v-for="p in presets"
            :key="p.label"
            class="rounded-lg border border-line px-3 py-1.5 text-[12px] hover:border-brand hover:text-brand"
            @click="applyPreset(p)"
          >
            {{ p.label }}
          </button>
        </div>
        <p v-if="presetNote" class="mb-2 text-[11px] text-brand">{{ presetNote }}</p>

        <div class="flex flex-col gap-3">
          <div>
            <label class="mb-1 block text-[12px] text-muted">Base URL</label>
            <input
              v-model="form.base_url"
              placeholder="https://xxx/v1"
              class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
            />
          </div>
          <div>
            <label class="mb-1 block text-[12px] text-muted">API Key</label>
            <div class="flex gap-2">
              <input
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
            <p class="mt-1 text-[11px] text-muted">
              {{ localMode ? '本地 Ollama 无需 Key，留空即可' : '仅存本机 data/ai-config.json，不入库、不回发明文' }}
            </p>
          </div>
        </div>

        <button
          class="mt-3 rounded-lg bg-brand px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="saving || pulling"
          @click="saveAndPull"
        >
          {{ saving || pulling ? '处理中…' : '保存并拉取模型清单' }}
        </button>
      </div>

      <!-- 步骤 2 & 3 -->
      <div class="mb-5 rounded-lg border border-line p-4">
        <p class="mb-3 text-[13px] font-medium">
          <span class="mr-1 rounded bg-brand/10 px-1.5 py-0.5 text-[11px] text-brand">2</span>
          从清单里选模型
        </p>

        <p v-if="!modelsLoaded" class="py-3 text-[12px] text-muted">
          还没拉到清单。先在上方填好地址与 Key，点「保存并拉取模型清单」。
        </p>

        <template v-else>
          <div class="flex flex-col gap-3">
            <div>
              <label class="mb-1 block text-[12px] text-muted">成稿模型（成稿 / 选题建议）</label>
              <select
                v-model="form.model_draft"
                class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
                @change="resetTests"
              >
                <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
              </select>
              <p v-if="modelNotes[form.model_draft]" class="mt-1 text-[11px] text-warn">
                {{ modelNotes[form.model_draft] }}
              </p>
              <p
                v-else-if="!modelInfo(form.model_draft).usable"
                class="mt-1 text-[11px] text-danger"
              >
                该模型走 {{ modelInfo(form.model_draft).label }}，本项目暂不支持
              </p>
            </div>

            <div>
              <label class="mb-1 block text-[12px] text-muted">诊断模型（留空则复用成稿模型）</label>
              <select
                v-model="form.model_diagnose"
                class="w-full rounded-lg border border-line px-3 py-2 text-[13px] outline-none focus:border-brand"
                @change="resetTests"
              >
                <option value="">（复用成稿模型）</option>
                <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
              </select>
              <p v-if="modelNotes[form.model_diagnose]" class="mt-1 text-[11px] text-warn">
                {{ modelNotes[form.model_diagnose] }}
              </p>
            </div>
          </div>

          <button
            class="mt-3 rounded-lg border border-line px-4 py-2 text-[13px] hover:border-brand hover:text-brand disabled:opacity-50"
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
          class="rounded-lg bg-brand px-4 py-2 text-[13px] text-white disabled:opacity-50"
          :disabled="saving || !allTestedOk"
          @click="confirm"
        >
          {{ saving ? '保存中' : '确认使用' }}
        </button>
        <span
          class="rounded-md px-2 py-1 text-[11px]"
          :class="configured ? 'bg-ok/10 text-ok' : 'bg-warn/10 text-warn'"
        >
          {{ configured ? '已配置' : '未配置 · AI 功能暂不可用' }}
        </span>
        <span v-if="!allTestedOk" class="text-[11px] text-muted">需先测试通过才能确认</span>
      </div>

      <p v-if="toast" class="mt-3 text-[12px] text-muted">{{ toast }}</p>
    </div>
  </PageShell>
</template>
