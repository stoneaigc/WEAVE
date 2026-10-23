import { createRouter, createWebHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/dashboard' },
  { path: '/dashboard', component: () => import('./views/Dashboard.vue'), meta: { title: '热点看板' } },
  { path: '/workspace', component: () => import('./views/Workspace.vue'), meta: { title: '成稿工作台' } },
  { path: '/topics', component: () => import('./views/Topics.vue'), meta: { title: '选题池管理' } },
  { path: '/publish', component: () => import('./views/Publish.vue'), meta: { title: '发布管理' } },
  { path: '/sources', component: () => import('./views/Sources.vue'), meta: { title: '数据源' } },
  { path: '/accounts', component: () => import('./views/Accounts.vue'), meta: { title: '账号总览' } },
  { path: '/accounts/:id', component: () => import('./views/AccountDetail.vue'), meta: { title: '单账号详情' } },
  { path: '/schedules', component: () => import('./views/Schedules.vue'), meta: { title: '定时任务' } },
  { path: '/trash', component: () => import('./views/Trash.vue'), meta: { title: '回收站' } },
  { path: '/settings', component: () => import('./views/Settings.vue'), meta: { title: 'AI 模型设置' } }
]

export default createRouter({
  history: createWebHistory(),
  routes
})
