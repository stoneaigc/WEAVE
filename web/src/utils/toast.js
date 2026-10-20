import { ref } from 'vue'

/**
 * 页面级轻提示。
 *
 * 以前每个 view 自己维护一个字符串 toaster：没有定时器（成功提示永久挂着），
 * 颜色判据也各不相同（有的恒红、有的靠 includes('失败')）。
 * 这里统一成 { text, type }：type 决定颜色，2.5 秒后自动消失。
 * 不抽全局组件——只是底部一行文案，传值比挂载节点省事。
 */
export function useToast(ms = 2500) {
  const toast = ref({ text: '', type: 'ok' })
  let timer = null

  function notify(text, type = 'ok') {
    toast.value = { text, type }
    clearTimeout(timer)
    timer = setTimeout(() => (toast.value = { text: '', type: 'ok' }), ms)
  }

  return { toast, notify }
}
