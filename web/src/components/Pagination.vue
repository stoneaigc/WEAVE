<script setup>
import { computed } from 'vue'

const props = defineProps({
  pagination: { type: Object, required: true },
  sizes: { type: Array, default: () => [10, 20, 50, 100] },
  /** 顶部那一份只要翻页控件：条数统计与每页条数放在底部那一份，避免重复 */
  compact: { type: Boolean, default: false },
  /**
   * 极简形态，给 1/3 宽度的侧栏用。
   * 侧栏只有 ~217px，放完整分页（共 N 条 + 每页条数 + 9 个页码）会折成三行、
   * 高 96px，看起来像一块糊在一起的补丁——实测过，不是预防性设计。
   * 这里只留「上一页 / 第 x/y 页 / 下一页」。
   */
  mini: { type: Boolean, default: false },
  /** 请求进行中：禁掉全部翻页入口，避免连点造成响应乱序 */
  busy: { type: Boolean, default: false }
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
  <template v-if="total > 0">
    <nav
      v-if="mini"
      aria-label="分页导航"
      class="mt-3 flex items-center justify-end gap-2 border-t border-line pt-2"
    >
      <button
        aria-label="上一页"
        class="rounded border border-line px-2 py-0.5 text-[12px] leading-5 disabled:opacity-40"
        :disabled="busy || !pagination.hasPrev"
        @click="go(current - 1)"
      >
        ‹
      </button>
      <span class="text-[12px] tabular-nums text-muted">{{ current }} / {{ totalPages }}</span>
      <button
        aria-label="下一页"
        class="rounded border border-line px-2 py-0.5 text-[12px] leading-5 disabled:opacity-40"
        :disabled="busy || !pagination.hasNext"
        @click="go(current + 1)"
      >
        ›
      </button>
    </nav>

    <div
      v-else
      class="flex flex-wrap items-center gap-3"
      :class="compact ? 'mb-3 justify-end' : 'mt-4 justify-between border-t border-line pt-3'"
    >
      <div v-if="!compact" class="flex items-center gap-2 text-[12px] text-muted">
        <span>共 {{ total }} 条 · 第 {{ pagination.from }}-{{ pagination.to }} 条</span>
        <select
          aria-label="每页条数"
          class="rounded border border-line bg-white px-1.5 py-0.5 text-[12px] outline-none disabled:opacity-40"
          :value="pagination.perPage"
          :disabled="busy"
          @change="changeSize"
        >
          <option v-for="s in sizes" :key="s" :value="s">{{ s }} 条/页</option>
        </select>
      </div>

      <!-- 页面上会出现多份分页（看板顶部/底部、飙升榜），用 aria-label 区分各自归属 -->
      <nav aria-label="分页导航" class="flex items-center gap-1" :class="compact ? 'ml-auto' : ''">
        <button
          aria-label="上一页"
          class="rounded border border-line px-2 py-1 text-[12px] disabled:opacity-40"
          :disabled="busy || !pagination.hasPrev"
          @click="go(current - 1)"
        >
          上一页
        </button>
        <template v-for="(p, i) in pages" :key="i">
          <button
            v-if="p !== '…'"
            class="min-w-[28px] rounded border px-2 py-1 text-[12px] disabled:opacity-40"
            :class="
              p === current
                ? 'border-brand-ink bg-brand-ink text-white'
                : 'border-line hover:border-brand-ink'
            "
            :aria-label="`第 ${p} 页`"
            :aria-current="p === current ? 'page' : undefined"
            :disabled="busy || p === current"
            @click="go(p)"
          >
            {{ p }}
          </button>
          <!-- 省略号不是可操作项，用 span 而不是 button，免得能 Tab 聚焦却点了没反应 -->
          <span v-else class="px-1 text-[12px] text-muted">…</span>
        </template>
        <button
          aria-label="下一页"
          class="rounded border border-line px-2 py-1 text-[12px] disabled:opacity-40"
          :disabled="busy || !pagination.hasNext"
          @click="go(current + 1)"
        >
          下一页
        </button>
      </nav>
    </div>
  </template>
</template>
