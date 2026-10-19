<script setup>
import { computed } from 'vue'

const props = defineProps({
  pagination: { type: Object, required: true },
  sizes: { type: Array, default: () => [10, 20, 50, 100] }
})
const emit = defineEmits(['change'])

const total = computed(() => props.pagination.total || 0)
const totalPages = computed(() => props.pagination.totalPages || 1)
const current = computed(() => props.pagination.page || 1)

/**
 * 页码窗口：首末页常驻，当前页左右各 1 页，其余折叠成省略号。
 * 1 .. 4 5 6 .. 20  这种形态，避免 100 页时铺满一屏按钮。
 */
const pages = computed(() => {
  const tp = totalPages.value
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1)
  const set = new Set([1, tp, current.value, current.value - 1, current.value + 1])
  const list = [...set].filter((p) => p >= 1 && p <= tp).sort((a, b) => a - b)
  const out = []
  list.forEach((p, i) => {
    if (i > 0 && p - list[i - 1] > 1) out.push('…')
    out.push(p)
  })
  return out
})

function go(p) {
  if (p === '…' || p === current.value) return
  if (p < 1 || p > totalPages.value) return
  emit('change', { page: p, perPage: props.pagination.perPage })
}

function changeSize(e) {
  emit('change', { page: 1, perPage: Number(e.target.value) })
}
</script>

<template>
  <div
    v-if="total > 0"
    class="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3"
  >
    <div class="flex items-center gap-2 text-[12px] text-muted">
      <span>共 {{ total }} 条 · 第 {{ pagination.from }}-{{ pagination.to }} 条</span>
      <select
        class="rounded border border-line bg-white px-1.5 py-0.5 text-[12px] outline-none"
        :value="pagination.perPage"
        @change="changeSize"
      >
        <option v-for="s in sizes" :key="s" :value="s">{{ s }} 条/页</option>
      </select>
    </div>

    <div class="flex items-center gap-1">
      <button
        class="rounded border border-line px-2 py-1 text-[12px] disabled:opacity-40"
        :disabled="!pagination.hasPrev"
        @click="go(current - 1)"
      >
        上一页
      </button>
      <button
        v-for="(p, i) in pages"
        :key="i"
        class="min-w-[28px] rounded border px-2 py-1 text-[12px]"
        :class="
          p === current ? 'border-brand bg-brand text-white' : 'border-line hover:border-brand'
        "
        @click="go(p)"
      >
        {{ p }}
      </button>
      <button
        class="rounded border border-line px-2 py-1 text-[12px] disabled:opacity-40"
        :disabled="!pagination.hasNext"
        @click="go(current + 1)"
      >
        下一页
      </button>
    </div>
  </div>
</template>
