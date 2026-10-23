<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import Pagination from '../components/Pagination.vue'
import { downloadBundleMarkdown } from '../utils/export.js'
import { useToast } from '../utils/toast.js'

const route = useRoute()

const DEFAULT_PAGING = { page: 1, perPage: 10, total: 0, totalPages: 1, from: 0, to: 0 }

const { toast, notify } = useToast()

const aiReady = ref(false)
const platforms = ref([])
const topics = ref([])
const topicPaging = ref({ ...DEFAULT_PAGING })
const topicKeyword = ref('')

const currentTopic = ref(null)
const draftId = ref(null)
const title = ref('')
const body = ref('')

const generating = ref(false)
const saving = ref(false)
const adapting = ref(false)
const versions = ref([])

// AI 调优（FR-04）：直接作用于编辑器里的正文，改前留一份快照可撤销
const REFINE_OPS = [
  { key: 'shorten', label: '缩短', hint: '压到 400 字左右，保留骨架' },
  { key: 'expand', label: '扩写', hint: '扩到 1200+ 字，补细节和反例' },
  { key: 'reangle', label: '换角度', hint: '换切入视角重写，结论不变' },
  { key: 'adddata', label: '加数据', hint: '补数据口径与来源建议（不编数字）' }
]
const refining = ref('')
const lastBody = ref('')
const reangleOpen = ref(false)
const reangleText = ref('')

// 标签是滑窗切出来的，难免有不合意的，所以适配文案整体开放编辑
const editingPlatform = ref('')
const editText = ref('')

const wordCount = computed(() => body.value.replace(/\s/g, '').length)

/* ------------------------------------------------------------------ *
 * 排版（公众号）
 *
 * 为什么单独做这一步而不是直接发：公众号自动发布要已认证的服务号/订阅号，
 * 没认证时那条路根本走不通。而「复制带内联样式的 HTML → 粘贴进后台」不需要任何资质，
 * 现在就能用，所以它是默认路径，API 发布是配置好之后才出现的加分项。
 * ------------------------------------------------------------------ */
const themes = ref([])
const layoutTheme = ref('classic')
const footerText = ref('')
const withTitle = ref(false)
const outline = ref('')
const layoutHtml = ref('')
const structured = ref(false)
const structuring = ref(false)
const editingOutline = ref(false)

async function loadThemes() {
  try {
    const { data } = await api.getLayoutThemes()
    themes.value = data.themes || []
  } catch {
    themes.value = [{ key: 'classic', label: '极简留白' }]
  }
}

async function loadRender() {
  if (!draftId.value) {
    layoutHtml.value = ''
    return
  }
  try {
    const { data } = await api.renderDraft(draftId.value, {
      theme: layoutTheme.value,
      footer: footerText.value,
      title: withTitle.value ? '1' : '0'
    })
    layoutHtml.value = data.html
    structured.value = data.structured
  } catch (e) {
    notify(`排版失败：${e.message}`, 'error')
  }
}

async function doStructure() {
  if (!draftId.value) return
  structuring.value = true
  notify('正在给正文加排版标记…')
  try {
    const { data } = await api.structureDraft(draftId.value)
    outline.value = data.outline || ''
    await loadRender()
    notify(`排版结构已生成（${(data.costMs / 1000).toFixed(1)}s）`)
  } catch (e) {
    notify(`生成排版结构失败：${e.message}`, 'error')
  } finally {
    structuring.value = false
  }
}

async function saveOutline() {
  if (!draftId.value) return
  try {
    await api.updateDraftOutline(draftId.value, outline.value)
    editingOutline.value = false
    await loadRender()
    notify('排版结构已保存')
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  }
}

/**
 * 复制富文本：公众号后台只认剪贴板里的 text/html，复制纯文本会丢掉全部样式。
 * ClipboardItem 在非 https 且非 localhost 下不可用，所以带 execCommand 兜底——
 * 那条老路子在本地起的服务上也能把富文本复制出去。
 */
async function copyRichText() {
  if (!layoutHtml.value) return
  try {
    if (window.ClipboardItem) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([layoutHtml.value], { type: 'text/html' }),
          'text/plain': new Blob([body.value], { type: 'text/plain' })
        })
      ])
      notify('已复制排版稿，去公众号后台正文区粘贴')
      return
    }
  } catch {
    /* 落到下面的兜底 */
  }

  const holder = document.createElement('div')
  holder.contentEditable = 'true'
  holder.innerHTML = layoutHtml.value
  holder.style.cssText = 'position:fixed;left:-9999px;top:0'
  document.body.appendChild(holder)
  const range = document.createRange()
  range.selectNodeContents(holder)
  const sel = window.getSelection()
  sel.removeAllRanges()
  sel.addRange(range)
  const ok = document.execCommand('copy')
  document.body.removeChild(holder)
  notify(ok ? '已复制排版稿，去公众号后台正文区粘贴' : '复制失败，请手动选中预览区内容复制', ok ? 'info' : 'error')
}

async function loadTopics(page = topicPaging.value.page, perPage = topicPaging.value.perPage) {
  try {
    const { data } = await api.getTopics({
      q: topicKeyword.value,
      page,
      perPage
    })
    topics.value = data.items
    topicPaging.value = data.pagination
  } catch (e) {
    notify(e.message, 'error')
  }
}

// 连点两个选题时两次异步会乱序返回，用自增序号丢弃过期响应，防止载入错误的成稿
let pickSeq = 0

/** 载入某选题下已有的成稿（没有则清空编辑器，等用户点 AI 成稿） */
async function pickTopic(t) {
  const seq = ++pickSeq
  currentTopic.value = t
  title.value = t.title
  draftId.value = null
  body.value = ''
  versions.value = []
  try {
    // 列表接口不带 topic_id 过滤，这里用选题标题反查成稿再精确匹配
    const list = await api.getDrafts({ q: t.title, page: 1, perPage: 5 })
    if (seq !== pickSeq) return
    const hit = list.data.items.find((d) => d.topic_id === t.id)
    if (!hit) return
    const { data } = await api.getDraft(hit.id)
    if (seq !== pickSeq) return
    draftId.value = data.id
    title.value = data.title
    body.value = data.body || ''
    outline.value = data.outline_md || ''
    versions.value = data.versions || []
    await loadRender()
  } catch (e) {
    if (seq !== pickSeq) return
    notify(`载入成稿失败：${e.message}`, 'error')
  }
}

async function openDraft(id) {
  const { data } = await api.getDraft(id)
  draftId.value = data.id
  title.value = data.title
  body.value = data.body || ''
  outline.value = data.outline_md || ''
  versions.value = data.versions || []
  await loadRender()
}

async function generate() {
  if (!currentTopic.value) {
    notify('先在左侧选一个选题', 'error')
    return
  }
  generating.value = true
  notify('AI 成稿中，通常 10 秒左右…')
  try {
    const { data } = await api.generateDraft({
      topic_id: currentTopic.value.id,
      title: currentTopic.value.title
    })
    await openDraft(data.id)
    notify(`成稿完成：${data.wordCount} 字，耗时 ${(data.costMs / 1000).toFixed(1)}s`)
    await loadTopics()
  } catch (e) {
    notify(`成稿失败：${e.message}`, 'error')
  } finally {
    generating.value = false
  }
}

async function save() {
  if (!title.value.trim()) {
    notify('标题不能为空', 'error')
    return
  }
  saving.value = true
  try {
    if (draftId.value) {
      await api.updateDraft(draftId.value, { title: title.value, body: body.value })
      notify('已保存')
    } else {
      const { data } = await api.createDraft({
        topic_id: currentTopic.value?.id || null,
        title: title.value,
        body: body.value
      })
      draftId.value = data.id
      notify('已创建')
    }
  } catch (e) {
    notify(`保存失败：${e.message}`, 'error')
  } finally {
    saving.value = false
  }
}

/**
 * 调优走的是「编辑器里的当前正文」，哪怕还没保存也能调。
 * 已落库的成稿会被服务端同步更新并清掉旧适配版（正文变了，旧文案不能用）。
 */
async function refine(op, extra = '') {
  if (!body.value.trim()) {
    notify('没有正文可以调优', 'error')
    return
  }
  refining.value = op
  notify('AI 调优中，通常 10 秒左右…')
  try {
    const { data } = await api.refineDraft({
      draft_id: draftId.value,
      title: title.value,
      body: body.value,
      op,
      extra
    })
    lastBody.value = body.value
    body.value = data.body
    versions.value = []
    reangleOpen.value = false
    reangleText.value = ''
    notify(
      `${data.message}（目标 ${data.target}）` +
        (data.saved ? '；旧适配版已失效，请重新适配' : '；尚未入库，记得点「保存成稿」')
    )
  } catch (e) {
    notify(`调优失败：${e.message}`, 'error')
  } finally {
    refining.value = ''
  }
}

/** 只回滚编辑器内容；已入库的话需要再点一次保存 */
function undoRefine() {
  if (!lastBody.value) return
  body.value = lastBody.value
  lastBody.value = ''
  notify('已撤销上一次调优' + (draftId.value ? '，点「保存成稿」写回库里' : ''))
}

async function adaptOne(p) {
  if (!draftId.value) return
  try {
    await api.adaptDraft(draftId.value, p.key)
    const { data } = await api.getDraft(draftId.value)
    versions.value = data.versions
    notify(`已适配${p.label}`)
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function adaptAll() {
  if (!draftId.value) return
  adapting.value = true
  try {
    await api.adaptAll(draftId.value)
    const { data } = await api.getDraft(draftId.value)
    versions.value = data.versions
    notify('已适配全部平台')
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    adapting.value = false
  }
}

/** 导出：正文 + 已适配的各平台版，一次带全 */
function exportAll() {
  const map = {}
  platforms.value.forEach((p) => (map[p.key] = p.label))
  downloadBundleMarkdown({ title: title.value, body: body.value, versions: versions.value, platformMap: map })
  notify('已导出 Markdown（正文 + 已适配平台版）')
}

function startEdit(p) {
  const v = versionOf(p.key)
  if (!v) return
  editingPlatform.value = p.key
  editText.value = v.body
}

async function saveEdit(p) {
  try {
    await api.updateDraftVersion(draftId.value, p.key, editText.value)
    const { data } = await api.getDraft(draftId.value)
    versions.value = data.versions
    editingPlatform.value = ''
    notify(`${p.label}文案已更新`)
  } catch (e) {
    notify(e.message, 'error')
  }
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text)
    notify(`${label}已复制到剪贴板`)
  } catch {
    notify('复制失败，请手动选中文本', 'error')
  }
}

const versionOf = (key) => versions.value.find((v) => v.platform === key)

onMounted(async () => {
  try {
    aiReady.value = (await api.getAiSettings()).data.configured
    platforms.value = (await api.getPlatforms()).data.platforms
  } catch {
    /* 未配置也不影响手动写作 */
  }
  await loadThemes()
  await loadTopics()

  // 从选题池点「去写」进来时自动定位
  const qid = Number(route.query.topic)
  if (qid) {
    const { data } = await api.getTopics({ page: 1, perPage: 200 })
    const t = data.items.find((x) => x.id === qid)
    if (t) await pickTopic(t)
  }
})
</script>

<template>
  <PageShell
    title="成稿工作台"
    desc="选一个选题 → AI 成稿 → 微调 → 一键适配 5 个平台复制走。没配 AI 也能手动写。"
    step="FR-04 / FR-05 · Step 6"
  >
    <div class="grid gap-4 lg:grid-cols-3">
      <!-- 选题列表 -->
      <div class="rounded-xl border border-line bg-white p-4">
        <p class="mb-2 text-[13px] font-medium">选题</p>
        <input
          v-model="topicKeyword"
          aria-label="搜索选题"
          placeholder="搜索选题，回车"
          class="mb-2 w-full rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
          @keyup.enter="loadTopics(1)"
        />
        <p v-if="!topics.length" class="py-4 text-center text-[12px] text-muted">暂无选题</p>
        <ul v-else class="flex flex-col gap-1">
          <li v-for="t in topics" :key="t.id">
            <button
              class="w-full rounded-lg border px-2.5 py-2 text-left text-[12px]"
              :class="
                currentTopic?.id === t.id
                  ? 'border-brand bg-brand/5 text-brand-ink'
                  : 'border-line hover:border-brand'
              "
              @click="pickTopic(t)"
            >
              <span class="block truncate font-medium">{{ t.title }}</span>
              <span class="text-[12px] text-muted">{{ t.status }}</span>
            </button>
          </li>
        </ul>
        <Pagination
          :pagination="topicPaging"
          :sizes="[10, 20]"
          @change="(p) => loadTopics(p.page, p.perPage)"
        />
      </div>

      <!-- 编辑器 -->
      <div class="lg:col-span-2 rounded-xl border border-line bg-white p-4">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <button
            class="rounded-lg px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
            :class="aiReady ? 'bg-brand' : 'bg-gray-300'"
            :disabled="!aiReady || generating || !currentTopic"
            :title="aiReady ? '' : '请先在 AI 模型设置页完成配置'"
            @click="generate"
          >
            {{ generating ? '成稿中…' : 'AI 成稿' }}
          </button>
          <button
            class="rounded-lg border border-line px-3 py-1.5 text-[12px] disabled:opacity-50"
            :disabled="saving"
            @click="save"
          >
            {{ saving ? '保存中' : '保存成稿' }}
          </button>
          <button
            class="rounded-lg border border-line px-3 py-1.5 text-[12px] disabled:opacity-50"
            :disabled="!draftId || adapting"
            @click="adaptAll"
          >
            {{ adapting ? '适配中' : '一键适配全部' }}
          </button>
          <button
            class="rounded-lg border border-line px-3 py-1.5 text-[12px] disabled:opacity-50"
            :disabled="!body.trim()"
            @click="exportAll"
          >
            导出 .md
          </button>
          <span class="ml-auto text-[12px] text-muted">{{ wordCount }} 字</span>
        </div>

        <!-- AI 调优（FR-04） -->
        <div class="mb-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span class="text-[12px] text-muted">AI 调优</span>
          <button
            v-for="op in REFINE_OPS"
            :key="op.key"
            class="rounded-lg border border-line px-2.5 py-1 text-[12px] disabled:opacity-50"
            :class="reangleOpen && op.key === 'reangle' ? 'border-brand text-brand-ink' : 'hover:border-brand hover:text-brand-ink'"
            :disabled="!aiReady || !!refining || !body.trim()"
            :title="op.hint"
            @click="op.key === 'reangle' ? (reangleOpen = !reangleOpen) : refine(op.key)"
          >
            {{ refining === op.key ? '处理中…' : op.label }}
          </button>
          <button
            v-if="lastBody"
            class="rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-warn hover:text-warn"
            @click="undoRefine"
          >
            撤销调优
          </button>
          <span class="ml-auto text-[12px] text-muted">改的是编辑器里的当前正文</span>
        </div>
        <div v-if="reangleOpen" class="mb-3 flex gap-2">
          <input
            v-model="reangleText"
            placeholder="想换成什么角度？留空则由 AI 自选"
            class="flex-1 rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
            @keyup.enter="refine('reangle', reangleText)"
          />
          <button
            class="rounded-lg bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
            :disabled="!!refining"
            @click="refine('reangle', reangleText)"
          >
            执行
          </button>
        </div>

        <p v-if="!aiReady" class="mb-3 text-[12px] text-warn">
          未配置 AI 模型，
          <router-link to="/settings" class="text-brand-ink underline">去设置</router-link>
          后可用 AI 成稿；手动写 + 适配现在就能用。
        </p>

        <input
          v-model="title"
          aria-label="文章标题"
          placeholder="文章标题"
          class="mb-2 w-full rounded-lg border border-line px-3 py-2 text-[13px] font-medium outline-none focus:border-brand"
        />
        <textarea
          v-model="body"
          rows="18"
          aria-label="正文内容"
          placeholder="正文。点「AI 成稿」自动生成，也可以直接粘贴或手写。"
          class="w-full rounded-lg border border-line p-3 text-[13px] leading-relaxed outline-none focus:border-brand"
        ></textarea>

        <!-- 排版：结构化正文 → 公众号可用的内联样式 HTML -->
        <div v-if="draftId" class="mt-4 border-t border-line pt-4">
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <p class="text-[13px] font-medium">排版 · 公众号</p>
            <button
              class="rounded-lg px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
              :class="aiReady ? 'bg-brand' : 'bg-gray-300'"
              :disabled="!aiReady || structuring || !body.trim()"
              :title="aiReady ? '' : '请先在 AI 模型设置页完成配置'"
              @click="doStructure"
            >
              {{ structuring ? '生成中…' : structured ? '重新打标记' : '生成排版结构' }}
            </button>
            <select
              v-model="layoutTheme"
              aria-label="排版皮肤"
              class="rounded-lg border border-line px-2 py-1.5 text-[12px] outline-none focus:border-brand"
              @change="loadRender"
            >
              <option v-for="t in themes" :key="t.key" :value="t.key">{{ t.label }}</option>
            </select>
            <button
              class="rounded-lg border border-line px-2.5 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
              @click="editingOutline = !editingOutline"
            >
              {{ editingOutline ? '收起结构' : '编辑结构' }}
            </button>
            <button
              class="rounded-lg border border-brand bg-brand-ink px-3 py-1.5 text-[12px] text-white disabled:opacity-50"
              :disabled="!layoutHtml"
              @click="copyRichText"
            >
              复制富文本
            </button>
            <span class="ml-auto text-[12px] text-muted">
              {{ structured ? '已结构化' : '未结构化 · 按纯文本排版' }}
            </span>
          </div>

          <div class="mb-2 flex flex-wrap items-center gap-3">
            <input
              v-model="footerText"
              aria-label="尾部引导语"
              placeholder="尾部引导语（留空则不显示）"
              class="flex-1 rounded-lg border border-line px-2.5 py-1.5 text-[12px] outline-none focus:border-brand"
              @change="loadRender"
            />
            <label class="flex items-center gap-1.5 text-[12px] text-muted">
              <input v-model="withTitle" type="checkbox" class="accent-brand" @change="loadRender" />
              正文里带标题
            </label>
          </div>

          <div v-if="editingOutline" class="mb-2">
            <textarea
              v-model="outline"
              rows="12"
              aria-label="结构化正文"
              placeholder="Markdown 子集：## 小标题 / - 要点 / > 金句 / **加粗**"
              class="w-full rounded-lg border border-brand p-2 text-[12px] leading-relaxed outline-none"
            ></textarea>
            <button
              class="mt-1 rounded-lg border border-brand bg-brand-ink px-3 py-1.5 text-[12px] text-white"
              @click="saveOutline"
            >
              保存结构
            </button>
          </div>

          <!-- 手机框预览：宽度锁死 375 是为了按公众号实际阅读宽度看排版 -->
          <div class="mt-3 flex justify-center">
            <div class="w-[375px] max-w-full rounded-2xl border border-line bg-white p-3">
              <div class="max-h-[420px] overflow-auto">
                <!-- 内容由服务端渲染并已做 HTML 转义，不含用户可控的原始标签 -->
                <div v-html="layoutHtml"></div>
              </div>
            </div>
          </div>
          <p class="mt-2 text-[12px] text-muted">
            复制后直接粘贴进公众号后台正文区，样式会保留。HTML 里的本地图片不会被微信抓取，图片需单独上传。
          </p>
        </div>

        <!-- 适配结果 -->
        <div v-if="draftId" class="mt-4 border-t border-line pt-4">
          <p class="mb-2 text-[13px] font-medium">多平台适配</p>
          <div class="grid gap-2 sm:grid-cols-2">
            <div
              v-for="p in platforms"
              :key="p.key"
              class="rounded-lg border border-line p-3"
            >
              <div class="mb-1 flex items-center justify-between">
                <p class="text-[12px] font-medium">{{ p.label }}</p>
                <span v-if="versionOf(p.key)" class="text-[12px] text-muted">
                  {{ versionOf(p.key).body.length }} 字
                </span>
              </div>
              <p class="mb-2 text-[12px] text-muted">{{ p.note }}</p>
              <div class="flex gap-1">
                <button
                  class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                  @click="adaptOne(p)"
                >
                  {{ versionOf(p.key) ? '重新适配' : '适配' }}
                </button>
                <button
                  v-if="versionOf(p.key)"
                  class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                  @click="copyText(versionOf(p.key).body, p.label)"
                >
                  复制
                </button>
                <button
                  v-if="versionOf(p.key) && editingPlatform !== p.key"
                  class="rounded border border-line px-2 py-1 text-[12px] hover:border-brand hover:text-brand-ink"
                  @click="startEdit(p)"
                >
                  编辑
                </button>
                <button
                  v-if="editingPlatform === p.key"
                  class="rounded border border-brand bg-brand-ink px-2 py-1 text-[12px] text-white"
                  @click="saveEdit(p)"
                >
                  保存
                </button>
                <button
                  v-if="editingPlatform === p.key"
                  class="rounded border border-line px-2 py-1 text-[12px]"
                  @click="editingPlatform = ''"
                >
                  取消
                </button>
              </div>
              <textarea
                v-if="editingPlatform === p.key"
                v-model="editText"
                rows="10"
                class="mt-2 w-full rounded-lg border border-brand p-2 text-[12px] leading-relaxed outline-none"
              ></textarea>
              <pre
                v-else-if="versionOf(p.key)"
                class="mt-2 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-bg p-2 text-[12px] text-muted"
                >{{ versionOf(p.key).body }}</pre
              >
            </div>
          </div>
        </div>

        <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
          {{ toast.text }}
        </p>
      </div>
    </div>
  </PageShell>
</template>
