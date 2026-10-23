<script setup>
import { ref, onMounted } from 'vue'
import { api } from '../api.js'
import PageShell from '../components/PageShell.vue'
import { useToast } from '../utils/toast.js'

const { toast, notify } = useToast()

const items = ref([])
const loading = ref(false)
const keyword = ref('')
const filterEntity = ref('')

async function load() {
  loading.value = true
  try {
    const { data } = await api.getTrash({ q: keyword.value, entity: filterEntity.value })
    items.value = data.items
  } catch (e) {
    notify(e.message, 'error')
  } finally {
    loading.value = false
  }
}

async function restore(row) {
  try {
    const r = await api.restoreTrash(row.id)
    notify(r.message || '已还原')
    await load()
  } catch (e) {
    // 还原失败必须原样转达：用户是冲着「找回来」来的，含糊的提示会让人反复点
    notify(e.message, 'error')
  }
}

async function purge(row) {
  if (!confirm(`彻底删除「${row.title || '无标题'}」？这一步之后就找不回来了。`)) return
  try {
    await api.purgeTrash(row.id)
    await load()
    notify('已彻底删除')
  } catch (e) {
    notify(`删除失败：${e.message}`, 'error')
  }
}

onMounted(load)

async function emptyAll() {
  if (!items.value.length) return
  if (!confirm(`清空回收站？共 ${items.value.length} 条，之后都找不回来了。`)) return
  try {
    const r = await api.emptyTrash()
    await load()
    notify(r.message || '已清空')
  } catch (e) {
    notify(`清空失败：${e.message}`, 'error')
  }
}
</script>

<template>
  <PageShell
    title="回收站"
    desc="删掉的成稿、选题、素材先躺在这里，30 天内可还原；清理任务跑过之后超期的会被彻底清掉。"
    step="删除可逆 · 迭代 1"
  >
    <div class="mb-4 flex flex-wrap items-center gap-2">
      <select
        v-model="filterEntity"
        aria-label="按类型筛选"
        class="rounded-lg border border-line bg-white px-3 py-1.5 text-[13px]"
        @change="load"
      >
        <option value="">全部类型</option>
        <option value="draft">成稿</option>
        <option value="topic">选题</option>
        <option value="material">素材</option>
      </select>
      <input
        v-model="keyword"
        aria-label="按标题搜索回收站"
        placeholder="搜标题，回车"
        class="w-56 rounded-lg border border-line px-3 py-1.5 text-[13px] outline-none focus:border-brand"
        @keyup.enter="load"
      />
      <button
        v-if="items.length"
        class="ml-auto rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
        @click="emptyAll"
      >
        清空回收站
      </button>
    </div>

    <div class="rounded-xl border border-line bg-white p-4">
      <p v-if="!items.length && !loading" class="py-8 text-center text-[13px] text-muted">
        回收站是空的。删掉的成稿、选题、素材会先放到这里。
      </p>
      <p v-if="loading" class="py-8 text-center text-[13px] text-muted">加载中…</p>

      <ul v-else-if="items.length" class="divide-y divide-line">
        <li v-for="row in items" :key="row.id" class="flex items-center gap-3 py-3">
          <span class="shrink-0 rounded bg-line px-1.5 py-0.5 text-[12px] text-ink">
            {{ row.entity_label }}
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[13px]">{{ row.title || '（无标题）' }}</p>
            <p class="text-[12px] text-muted">原 id {{ row.ref_id }} · 删除于 {{ row.deleted_at }}</p>
          </div>
          <button
            class="shrink-0 rounded border border-line px-2 py-1 text-[12px] hover:border-ok hover:text-ok"
            @click="restore(row)"
          >
            还原
          </button>
          <button
            class="shrink-0 rounded border border-line px-2 py-1 text-[12px] hover:text-danger"
            @click="purge(row)"
          >
            彻底删除
          </button>
        </li>
      </ul>
    </div>

    <p v-if="toast.text" class="mt-3 text-[12px]" :class="toast.type === 'error' ? 'text-danger' : 'text-muted'">
      {{ toast.text }}
    </p>
  </PageShell>
</template>
