<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { Toaster } from '@/components/ui/sonner'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'

const manager = useManagerStore()
const preferences = usePreferencesStore()
const props = defineProps<{ inlineRecovery?: boolean }>()
const recoveryOpen = ref(false)
const theme = computed(() => preferences.theme === 'auto' ? 'system' : preferences.theme)

watch(() => manager.notice, (message) => {
  if (message) {
    toast.success(message, { id: 'manager-notice' })
    manager.notice = ''
  }
}, { immediate: true })
watch([() => manager.error, () => manager.errorCode, () => !!manager.config], ([message, code, configured]) => {
  recoveryOpen.value = !!message && (!configured || code === 'CONFIG_CORRUPT')
  if (message && !recoveryOpen.value) {
    toast.error('操作未完成', { id: 'manager-error', description: message, duration: 8000 })
  } else {
    toast.dismiss('manager-error')
  }
}, { immediate: true })
watch(() => manager.monitorError, (message) => {
  if (message) {
    toast.error('监控暂不可用', {
      id: 'monitor-error',
      description: `${message}。保留上次采样，相关操作暂不可用。`,
      duration: Infinity,
      action: { label: '重试', onClick: () => { void manager.refresh() } },
    })
  } else {
    toast.dismiss('monitor-error')
  }
}, { immediate: true })
watch(() => manager.snapshot?.profiles, (profiles) => {
  for (const profile of profiles ?? []) {
    const id = `stop-timeout-${profile.id}`
    if (profile.state === 'stopped') toast.dismiss(id)
    if (!profile.error?.includes('停止超时')) continue
    const name = manager.profiles.find((item) => item.id === profile.id)?.name ?? '实例'
    toast.error(`${name} 停止超时`, {
      id,
      description: '实例仍在后台运行，请强制结束后再重新打开。',
      duration: Infinity,
      action: { label: '强制结束', onClick: () => { void manager.action(profile.id, 'forceStop') } },
    })
  }
}, { deep: true, immediate: true })
onMounted(() => {
  if (!desktop) toast.info('浏览器预览', {
    description: '请运行 MultiAWE 桌面应用，使用资料管理、启动和监控功能。',
    duration: 8000,
  })
})
</script>

<template>
  <Toaster :theme="theme" position="bottom-right" close-button />
  <AlertDialog v-if="!props.inlineRecovery" :open="recoveryOpen" @update:open="recoveryOpen = $event">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>配置读取失败</AlertDialogTitle>
        <AlertDialogDescription class="whitespace-pre-wrap break-all">{{ manager.error }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="manager.loading">关闭</AlertDialogCancel>
        <Button variant="outline" :disabled="manager.loading" @click="manager.load()">重新读取</Button>
        <Button
          v-if="manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable"
          :disabled="manager.loading"
          @click="manager.load('restore')"
        >从备份恢复，保留原文件</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
