<script setup lang="ts">
import { computed, ref } from 'vue'
import { RefreshCwIcon, ShieldCheckIcon } from '@lucide/vue'
import type { Snapshot } from '@multi-awe/shared'
import { toast } from 'vue-sonner'
import FieldHelp from '@/components/FieldHelp.vue'
import { Button } from '@/components/ui/button'
import { native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'

const manager = useManagerStore()
const sampling = computed(() => manager.snapshot?.ioSampling)
const busy = ref(false)
async function retry() {
  busy.value = true
  try {
    const action = sampling.value?.state === 'permissionRequired' ? 'enableIoSampling' : 'retryIoSampling'
    await manager.acceptSnapshot(await native<Snapshot>({ action }))
  } catch (error) {
    toast.error('无法启用采样', { description: String(error) })
  } finally { busy.value = false }
}
</script>

<template>
  <div v-if="sampling && sampling.state !== 'ready'" class="flex items-center gap-1 text-xs text-muted-foreground" role="status">
    <span>{{ sampling.state === 'permissionRequired' ? '采样需权限' : sampling.state === 'error' ? '采样不可用' : '采样中' }}</span>
    <FieldHelp label="磁盘和网络采样" :text="sampling.message || '首次采样正在建立基线，请稍候。'" />
    <Button v-if="sampling.state !== 'starting'" type="button" variant="outline" size="xs" :aria-label="sampling.state === 'permissionRequired' ? '授权磁盘和网络采样' : '重试磁盘和网络采样'" :disabled="busy" @click="retry">
      <ShieldCheckIcon v-if="sampling.state === 'permissionRequired'" data-icon="inline-start" />
      <RefreshCwIcon v-else data-icon="inline-start" />
      {{ busy ? '请稍候…' : sampling.state === 'permissionRequired' ? '授权采样' : '重试采样' }}
    </Button>
  </div>
</template>
