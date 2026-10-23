import { ref } from 'vue'

/**
 * 全局轻提示（模块级单例）。
 *
 * 以前每个 view 自己渲染一行 toast，位置在页面内容流的末尾——
 * 热点看板这种长页面，提示落在视口外，点了按钮等于没提示，
 * 用户只会觉得「点了没反应」。
 *
 * 更早的版本曾刻意决定「不抽全局组件，传值比挂载节点省事」，
 * 那个判断在短页面成立、在长页面翻车，所以现在反转：
 * 状态提到模块级单例，由 App.vue 挂一次 <ToastHost /> 固定浮在视口底部。
 * 各页面照旧 `useToast().notify(text, type)` 调用，脚本侧零改动；
 * view 里自己的那行 `<p v-if="toast.text">` 已删，避免双重显示。
 */
const toast = ref({ text: '', type: 'ok' })
let timer = null

const MS = 2500

function notify(text, type = 'ok') {
  toast.value = { text, type }
  clearTimeout(timer)
  timer = setTimeout(() => (toast.value = { text: '', type: 'ok' }), MS)
}

export { toast }

export function useToast() {
  return { toast, notify }
}
