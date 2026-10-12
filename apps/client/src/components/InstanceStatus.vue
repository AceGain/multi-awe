<script setup lang="ts">
import { computed } from 'vue'
import { stateLabels } from '@multi-awe/shared'
import { Badge } from '@/components/ui/badge'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{ profileId: string }>()
const manager = useManagerStore()
const runtime = computed(() => manager.runtime(props.profileId))
const state = computed(() => manager.monitorError ? 'unknown' : runtime.value?.state ?? 'unknown')
const variants = {
  running: 'success',
  starting: 'default',
  stopping: 'warning',
  stopped: 'secondary',
  error: 'destructive',
  unknown: 'warning',
} as const
const label = computed(() => state.value === 'running' && !runtime.value?.visible
  ? '后台运行'
  : stateLabels[state.value],
)
</script>

<template>
  <Badge :variant="variants[state]" :data-runtime-state="state">{{ label }}</Badge>
</template>
