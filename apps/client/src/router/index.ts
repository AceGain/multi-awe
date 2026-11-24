import { createRouter, createWebHashHistory, isNavigationFailure, NavigationFailureType } from 'vue-router'
import { useSettingsDialogStore } from '@/stores/settings-dialog'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/instances' },
    {
      path: '/instances',
      name: 'instances',
      component: () => import('@/views/InstancesView.vue'),
    },
    {
      path: '/instances/:id',
      name: 'instance-detail',
      component: () => import('@/views/InstanceDetailView.vue'),
    },
    {
      path: '/assistant',
      name: 'assistant',
      component: () => import('@/views/AssistantView.vue'),
    },
    {
      path: '/settings',
      name: 'settings',
      redirect: { name: 'instances' },
    },
    { path: '/settings/assistant', name: 'assistant-settings', redirect: { name: 'assistant' } },
    { path: '/:pathMatch(.*)*', redirect: '/instances' },
  ],
})

router.afterEach((to, _from, failure) => {
  if (failure && !isNavigationFailure(failure, NavigationFailureType.duplicated)) return
  if (to.redirectedFrom?.name === 'settings') useSettingsDialogStore().show('general')
  if (to.redirectedFrom?.name === 'assistant-settings') useSettingsDialogStore().show('agent')
})
