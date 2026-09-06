<script setup lang="ts">
import { computed } from 'vue'
import { parseConfig, type Config, type Profile, type ProfileInput, type Request } from '@multi-awe/shared'
import { toast } from 'vue-sonner'
import { reactView } from '@/migration/reactView'
import { chooseDirectory, native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import ProfileEditorForm, { type ProfileEditorProps } from './ProfileEditorForm'

const Editor = reactView(ProfileEditorForm)
const props = defineProps<{
  profile?: Profile
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}>()
const emit = defineEmits<{ close: []; saved: [id: string]; imported: [id: string] }>()
const manager = useManagerStore()

// Snapshot the editable values once, so monitoring updates never reset a draft.
const defaults: ProfileInput = props.profile
  ? { ...props.profile, proxy: { ...props.profile.proxy } }
  : {
      app: 'chatgpt',
      name: props.initialName ?? (props.source === 'default' ? 'ChatGPT A' : 'ChatGPT ' + (manager.profiles.length + 1)),
      note: '',
      color: '#be185d',
      source: props.source ?? 'managed',
      root: props.initialRoot ?? '',
      proxy: { ...(manager.config?.settings.defaultProxy ?? { mode: 'system', url: '' }) },
    }

async function save(value: ProfileInput, launch: boolean) {
  const profile = await manager.saveProfile(value, props.profile?.id)
  if (!profile) throw new Error(manager.error || '保存未完成，请重试。')
  if (launch) await manager.action(profile.id, 'start')
  emit('saved', profile.id)
  emit('close')
}

async function importProfile(request: Extract<Request, { action: 'importInstance' }>, launch: boolean) {
  const { config, profile } = await native<{ config: Config; profile: Profile }>(request)
  manager.config = parseConfig(config)
  if (launch && !(await manager.action(profile.id, 'start'))) {
    toast.warning('实例已导入，启动请求失败', { id: 'manager-error', description: manager.error, duration: 8000 })
  } else {
    toast.success('实例已导入')
  }
  void manager.refreshLogs().catch(() => {})
  void manager.refresh()
  emit('imported', profile.id)
  emit('close')
}

const editorProps = computed<ProfileEditorProps>(() => ({
  defaults,
  editing: !!props.profile,
  saving: !!manager.busy.saveProfile,
  defaultRoot: manager.config?.settings.defaultRoot ?? '',
  close: () => emit('close'),
  save,
  importProfile,
  browseRoot: chooseDirectory,
}))
</script>

<template>
  <Editor v-bind="editorProps" />
</template>
