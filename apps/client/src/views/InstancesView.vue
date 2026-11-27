<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import type { Profile, ProfileInput } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { reactView } from '@/migration/reactView'
import { instanceControlState, instanceStatus } from '@/components/InstanceControls'
import ProfileEditor from '@/components/ProfileEditor.vue'
import { InstancesPage, type InstancesPageProps } from './InstancesPage'

const manager = useManagerStore()
const router = useRouter()
const settings = useSettingsDialogStore()
const Page = reactView(InstancesPage)
const editor = ref<{
  profile?: Profile
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}>()
const rows = computed(() => manager.profiles.map(profile => ({
  profile,
  href: router.resolve({ name: 'instance-detail', params: { id: profile.id } }).href,
  metrics: manager.metrics(profile.id),
  controls: instanceControlState(manager, profile.id),
  status: instanceStatus(manager, profile.id),
})))
const candidates = computed(() => {
  const roots = new Set(manager.profiles.map(profile => profile.root.toLowerCase()))
  return manager.candidates.filter(candidate => !roots.has(candidate.root.toLowerCase()))
})
const pageProps = computed<InstancesPageProps>(() => ({
  rows: rows.value,
  candidates: candidates.value,
  loading: manager.loading,
  canRefresh: desktop && !manager.loading,
  canCreate: desktop && Boolean(manager.config),
  dragDisabled: !desktop || manager.loading || Boolean(manager.busy.reorderProfiles) || manager.profiles.length < 2,
  reordering: Boolean(manager.busy.reorderProfiles),
  onReorder: ids => manager.reorderProfiles(ids),
  onRefresh: () => { void manager.load() },
  onCreate: source => { editor.value = { source } },
  onEdit: profile => { editor.value = { profile } },
  onImport: candidate => {
    editor.value = { source: 'imported', initialRoot: candidate.root, initialName: candidate.name }
  },
  onAction: (id, kind) => { void manager.action(id, kind) },
}))

watch([() => manager.loading, () => manager.installation], ([loading, installation]) => {
  if (desktop && !loading && !installation) {
    toast.warning('未检测到 ChatGPT 桌面应用', {
      id: 'installation-missing',
      description: '请在设置的“本机环境”中重新检测。',
      duration: 8000,
      action: { label: '打开设置', onClick: () => settings.show('general') },
    })
  } else toast.dismiss('installation-missing')
}, { immediate: true })
onUnmounted(() => toast.dismiss('installation-missing'))
</script>

<template>
  <Page v-bind="pageProps" />
  <ProfileEditor v-if="editor" v-bind="editor"
    @close="editor = undefined" @imported="id => router.push({ name: 'instance-detail', params: { id } })" />
</template>
