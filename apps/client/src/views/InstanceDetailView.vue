<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { Snapshot } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { native, NativeError } from '@/services/native'
import { reactView } from '@/migration/reactView'
import InstanceActions from '@/components/InstanceActions.vue'
import ProfileEditor from '@/components/ProfileEditor.vue'
import type { ExportScope } from '@/components/InstanceExportDialog'
import InstanceDetailPage, { type DetailProps } from './InstanceDetailPage'

const Page = reactView(InstanceDetailPage)
const manager = useManagerStore()
const route = useRoute()
const router = useRouter()
const profile = computed(() => manager.profiles.find(item => item.id === route.params.id))
const runtime = computed(() => profile.value && manager.runtime(profile.value.id))
const editing = ref(false)

watch(() => profile.value?.id, () => {
  editing.value = false
})

watch([
  () => profile.value?.id,
  () => runtime.value?.error,
  () => runtime.value?.appearanceError,
  () => runtime.value?.appearanceOwned,
], ([id, error, appearanceError, appearanceOwned], _, onCleanup) => {
  if (!id || (!error && !appearanceError)) return
  const toastId = `instance-error-${id}`
  toast.error(appearanceError ? '窗口外观异常' : '实例需要处理', {
    id: toastId,
    description: [error, appearanceError].filter(Boolean).join('；'),
    duration: Infinity,
    ...(appearanceError && appearanceOwned ? {
      action: { label: '重新应用外观', onClick: () => { void manager.action(String(id), 'applyAppearance') } },
    } : {}),
  })
  onCleanup(() => toast.dismiss(toastId))
}, { immediate: true })
watch([
  () => profile.value?.id,
  () => runtime.value?.state === 'running' && profile.value?.source === 'imported' && !runtime.value?.appearanceOwned,
], ([id, external], _, onCleanup) => {
  if (!id || !external) return
  const toastId = `external-instance-${id}`
  toast.info('外部启动的实例', {
    id: toastId,
    description: '当前只观察与控制。下次通过 MultiAWE 启动时接管窗口外观。',
    duration: 8000,
  })
  onCleanup(() => toast.dismiss(toastId))
}, { immediate: true })
async function createShortcut(id: string, name: string, replace: boolean) {
  try {
    const result = await native<{ message: string }>({ action: 'shortcut', id, name, replace })
    manager.notice = result.message
    await manager.refreshLogs().catch(manager.report)
    return { kind: 'created' } as const
  } catch (reason) {
    const exists = reason instanceof NativeError && reason.code === 'SHORTCUT_EXISTS'
    const message = reason instanceof Error ? reason.message : String(reason)
    toast.error(exists ? '快捷方式已存在' : '快捷方式创建失败', {
      description: message,
    })
    return { kind: exists ? 'exists' : 'error', message } as const
  }
}
async function retrySampling() {
  const action = manager.snapshot?.ioSampling.state === 'permissionRequired' ? 'enableIoSampling' : 'retryIoSampling'
  try {
    await manager.acceptSnapshot(await native<Snapshot>({ action }))
  } catch (reason) {
    toast.error('无法启用采样', { description: String(reason) })
  }
}
async function remove(id: string) {
  if (await manager.remove(id)) await router.push('/instances')
}
function onExported(scope: ExportScope) {
  toast.success(scope === 'instance' ? '实例已加密导出' : '登录状态已加密导出', {
    description: '请单独保管迁移密码。恢复时，在添加实例中选择“导入实例”。',
  })
  void manager.refreshLogs().catch(() => {})
}
const pageProps = computed<DetailProps>(() => {
  const id = profile.value?.id
  return {
    profile: profile.value,
    runtime: runtime.value,
    sampledAt: manager.snapshot?.sampledAt,
    metrics: manager.metrics(id),
    sampling: manager.snapshot?.ioSampling,
    processes: manager.snapshot?.processes.filter(process => process.profileId === id) ?? [],
    logs: manager.logs.filter(log => log.profileId === id).slice(0, 15),
    canRemove: !!id && !manager.busy[id] && !manager.monitorError &&
      ['stopped', 'error'].includes(runtime.value?.state ?? ''),
    openEditor: () => { editing.value = true },
    onExported,
    openFolder: (profileId) => { void manager.openFolder('profile', profileId) },
    createShortcut,
    remove,
    retrySampling,
  }
})
</script>

<template>
  <Teleport v-if="profile" to="#page-actions">
    <InstanceActions :profile="profile" expanded responsive />
  </Teleport>
  <Page :key="profile?.id" v-bind="pageProps" />
  <ProfileEditor v-if="editing && profile" :key="profile.id" :profile="profile" @close="editing = false" />
</template>
