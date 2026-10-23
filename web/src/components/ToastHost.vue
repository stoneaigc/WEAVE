<script setup>
import { toast } from '../utils/toast.js'
</script>

<template>
  <!-- 固定在视口底部的全局提示：放内容流里会被长页面挤出视口外，等于没提示 -->
  <div class="pointer-events-none fixed inset-x-0 bottom-8 z-50 flex justify-center">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="translate-y-2 opacity-0"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="translate-y-2 opacity-0"
    >
      <div
        v-if="toast.text"
        class="max-w-[80%] rounded-lg px-4 py-2 text-[13px] text-white"
        :class="toast.type === 'error' ? 'bg-danger' : 'bg-ink'"
      >
        {{ toast.text }}
      </div>
    </Transition>
  </div>
</template>
