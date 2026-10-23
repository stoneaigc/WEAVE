<script setup>
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { api } from './api.js'
import ToastHost from './components/ToastHost.vue'

const route = useRoute()
const health = ref(null)
const aiConfigured = ref(false)

const groups = [
  {
    name: '工作台',
    items: [
      { to: '/dashboard', label: '热点看板' },
      { to: '/workspace', label: '成稿工作台' },
      { to: '/topics', label: '选题池' },
      { to: '/publish', label: '发布管理' },
      { to: '/sources', label: '数据源' }
    ]
  },
  {
    name: '账号监控',
    items: [{ to: '/accounts', label: '账号总览' }]
  },
  {
    name: '系统',
    items: [
      { to: '/schedules', label: '定时任务' },
      { to: '/trash', label: '回收站' },
      { to: '/settings', label: 'AI 模型设置' }
    ]
  }
]

onMounted(async () => {
  try {
    health.value = (await api.health()).data
  } catch {
    health.value = null
  }
  try {
    aiConfigured.value = (await api.getAiSettings()).data.configured
  } catch {
    aiConfigured.value = false
  }
})
</script>

<template>
  <div class="flex h-full flex-col">
    <header class="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-white px-5">
      <div class="flex items-baseline gap-2">
        <span class="block h-5 w-5 shrink-0 self-center rounded bg-brand"></span>
        <span class="text-[15px] font-medium">织流</span>
        <span class="text-[11px] font-medium uppercase tracking-[0.2em] text-muted">Weave</span>
      </div>
      <div class="ml-auto flex items-center gap-3 text-[12px] text-muted">
        <span v-if="health">数据库 {{ health.dbFile }} · {{ health.tables.length }} 张表</span>
        <span v-else class="text-danger">后端未连接</span>
      </div>
    </header>

    <div class="flex min-h-0 flex-1">
      <aside class="w-56 shrink-0 border-r border-line bg-white p-3">
        <nav class="flex flex-col gap-5">
          <div v-for="g in groups" :key="g.name">
            <p class="mb-1 px-3 text-[12px] tracking-wide text-muted">{{ g.name }}</p>
            <router-link
              v-for="item in g.items"
              :key="item.to"
              :to="item.to"
              class="flex items-center justify-between rounded-lg px-3 py-2 text-[13px] transition-colors"
              :class="
                route.path === item.to
                  ? 'bg-brand-bg font-medium text-brand-ink'
                  : 'text-ink hover:bg-canvas'
              "
            >
              <span>{{ item.label }}</span>
              <span
                v-if="item.to === '/settings' && !aiConfigured"
                class="h-1.5 w-1.5 rounded-full bg-warn"
                title="尚未配置 AI 模型"
              ></span>
            </router-link>
          </div>
        </nav>
      </aside>

      <main class="min-w-0 flex-1 overflow-auto p-6">
        <router-view />
      </main>
    </div>

    <!-- 全局操作提示：长页面里内容流末尾的提示会落在视口外，所以固定浮在视口上 -->
    <ToastHost />
  </div>
</template>
