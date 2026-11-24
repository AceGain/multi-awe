<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useDocumentVisibility } from '@vueuse/core'
import type { Snapshot } from '@multi-awe/shared'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { usePreferencesStore } from '@/stores/preferences'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import AppSidebar from '@/components/AppSidebar.vue'
import AppNotifications from '@/components/AppNotifications.vue'
import InstanceStatus from '@/components/InstanceStatus.vue'
import SettingsDialog from '@/components/SettingsDialog.vue'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { Separator } from '@/components/ui/separator'

usePreferencesStore()
const route = useRoute()
const router = useRouter()
const manager = useManagerStore()
const settings = useSettingsDialogStore()
const isDesktop = desktop
const appVersion = ref('')
const hidden = ref(false)
const visibility = useDocumentVisibility()
const interval = computed(() => (hidden.value || visibility.value === 'hidden' ? 10000 : 2000))
watch(interval, () => {
  if (isDesktop) void invoke('set_monitor_visible', { visible: interval.value === 2000 })
})
const listeners: UnlistenFn[] = []
let ready = false
const queued: string[][] = []
watch(
  () => JSON.stringify(manager.config?.profiles.map(({ id, name }) => [id, name])),
  () => {
    if (isDesktop)
      void invoke('set_tray_profiles').catch((reason) => manager.report(reason))
  },
)
async function launch(args: string[]) {
  const index = args.indexOf('--profile')
  if (index < 0) return
  if (!ready) {
    queued.push(args)
    return
  }
  const id = args[index + 1]
  if (!manager.profiles.some((p) => p.id === id)) {
    manager.report(new Error('快捷方式对应的实例不存在，可能已被移除。'))
    return
  }
  await router.push(`/instances/${id}`)
  if (args.includes('--details')) return
  const focus = args.includes('--focus')
  await manager.action(id!, focus && manager.canFocus(id!) ? 'focus' : 'start')
}
onMounted(async () => {
  window.addEventListener('keydown', preventPageSelectAll)
  if (isDesktop) {
    void getVersion()
      .then((version) => { appVersion.value = version })
      .catch((error) => console.warn('未能读取应用版本。', error))
    listeners.push(
      await listen<{ message: string }>('runtime-error', (event) => {
        manager.monitorError = event.payload.message
      }),
    )
    listeners.push(
      await listen<Snapshot>('runtime-updated', (event) => {
        void manager.acceptSnapshot(event.payload)
      }),
    )
    listeners.push(
      await listen<string[]>('launch-request', (event) => {
        void launch(event.payload)
      }),
    )
    listeners.push(
      await listen('hidden-to-tray', () => {
        hidden.value = true
      }),
    )
    listeners.push(
      await listen('manager-visible', () => {
        hidden.value = false
        void manager.refresh()
      }),
    )
  }
  await manager.load()
  ready = true
  if (isDesktop) {
    await launch(await invoke<string[]>('startup_arguments'))
    for (const args of queued) await launch(args)
    queued.length = 0
  }
})
onUnmounted(() => {
  window.removeEventListener('keydown', preventPageSelectAll)
  listeners.forEach((stop) => stop())
})
function preventPageSelectAll(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return
  const target = event.target
  if (target instanceof HTMLElement &&
      (target.matches('input, textarea') || target.isContentEditable)) return
  event.preventDefault()
}
const currentProfile = computed(() =>
  manager.profiles.find((profile) => profile.id === route.params.id),
)
const assistantPage = computed(() => route.name === 'assistant')
const pageTitle = computed(
  () =>
    ({ instances: '实例', assistant: '助手' })[String(route.name)] ??
    currentProfile.value?.name ??
    '实例详情',
)
</script>

<template>
  <SidebarProvider class="h-svh min-h-0 overflow-hidden">
    <AppSidebar />
    <SidebarInset class="@container/workspace min-h-0 min-w-0">
      <header
        class="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2"
      >
        <SidebarTrigger aria-label="展开或折叠侧栏" title="展开或折叠侧栏（Ctrl+B）" />
        <Separator orientation="vertical" class="data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center" />
        <div class="flex min-w-0 items-center gap-2">
          <h1 class="min-w-0 max-w-48 truncate text-sm font-medium" :title="pageTitle">
            {{ pageTitle }}
          </h1>
          <InstanceStatus v-if="route.name === 'instance-detail' && currentProfile" :profile-id="currentProfile.id" />
        </div>
        <div
          id="page-actions"
          class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2"
        />
      </header>
      <div
        id="main-content"
        class="min-h-0 flex-1"
        :class="assistantPage ? 'flex overflow-hidden' : 'overflow-y-auto overscroll-contain [scrollbar-gutter:stable]'"
      >
        <div class="flex flex-col" :class="assistantPage ? 'min-w-0 flex-1' : 'gap-3 p-3'">
          <RouterView v-if="assistantPage || !isDesktop || manager.config" />
          <p
            v-else-if="manager.loading"
            class="py-20 text-center text-muted-foreground"
            role="status"
          >
            正在读取本机配置与安装信息…
          </p>
          <Button v-else-if="manager.error" variant="outline" @click="manager.load()">重新读取配置</Button>
        </div>
      </div>
      <footer
        class="flex h-8 shrink-0 items-center justify-between gap-3 border-t px-4 text-xs text-muted-foreground"
      >
        <span v-if="!assistantPage" class="truncate">{{
          manager.loading
            ? '正在读取本机配置…'
            : `${manager.profiles.length} 个实例 · ${manager.snapshot?.profiles.filter((profile) => profile.state === 'running').length ?? 0} 个运行中`
        }}</span>
        <span v-if="appVersion" class="ml-auto shrink-0 tabular-nums">v{{ appVersion }}</span>
        <span v-else-if="!isDesktop" class="ml-auto hidden truncate sm:block">在桌面应用中使用本机管理功能</span>
      </footer>
    </SidebarInset>
    <SettingsDialog />
    <AppNotifications :inline-recovery="assistantPage || settings.open" />
  </SidebarProvider>
</template>
