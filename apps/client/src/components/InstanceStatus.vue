<script setup lang="ts">
import { computed } from 'vue'
import { reactView } from '@/migration/reactView'
import { InstanceStatusBadge, instanceStatus } from './InstanceControls'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{ profileId: string }>()
const manager = useManagerStore()
const Status = reactView(InstanceStatusBadge, 'span')
const status = computed(() => instanceStatus(manager, props.profileId))
</script>

<template>
  <Status v-bind="status" />
</template>
