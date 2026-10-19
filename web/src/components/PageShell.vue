<script setup>
defineProps({
  title: { type: String, required: true },
  desc: { type: String, default: '' },
  step: { type: String, default: '' }
})
</script>

<template>
  <div>
    <div class="mb-5 flex items-end justify-between">
      <div>
        <h1 class="text-[20px] font-medium">{{ title }}</h1>
        <p v-if="desc" class="mt-1 text-[13px] text-muted">{{ desc }}</p>
      </div>
      <span v-if="step" class="rounded-md bg-canvas px-2 py-1 text-[11px] text-muted">{{ step }}</span>
    </div>
    <slot />
  </div>
</template>
