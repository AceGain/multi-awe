<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import type { Profile } from '@multi-awe/shared'
import { reactView } from '@/migration/reactView'
import { InstanceActionButtons, instanceControlState, type InstanceActionProps } from './InstanceControls'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{
  profile: Profile
  expanded?: boolean
  responsive?: boolean
  details?: boolean
  editable?: boolean
}>()
const emit = defineEmits<{ edit: [] }>()
const manager = useManagerStore()
const router = useRouter()
const Actions = reactView(InstanceActionButtons)
const actions = computed<InstanceActionProps>(() => ({
  controls: instanceControlState(manager, props.profile.id),
  profileName: props.profile.name,
  expanded: props.expanded,
  responsive: props.responsive,
  editable: props.editable,
  detailsHref: props.details ? router.resolve({ name: 'instance-detail', params: { id: props.profile.id } }).href : undefined,
  onEdit: () => emit('edit'),
  onAction: kind => { void manager.action(props.profile.id, kind) },
}))
</script>

<template>
  <Actions v-bind="actions" />
</template>
