<script setup lang="ts">
import { computed, ref } from 'vue'
import { cn } from 'cn'
import { toast } from 'vue-sonner'
import { useForm } from '@tanstack/vue-form'
import { ProfileInputSchema, type Profile, type ProfileInput } from '@multi-awe/shared'
import { FolderOpenIcon } from '@lucide/vue'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import InstanceImportForm from '@/components/InstanceImportForm.vue'
import ProxyFields from '@/components/ProxyFields.vue'
import FieldHelp from '@/components/FieldHelp.vue'
import { useManagerStore } from '@/stores/manager'
import { chooseDirectory } from '@/services/native'

const props = defineProps<{
  profile?: Profile
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}>()
const emit = defineEmits<{ close: []; saved: [id: string]; imported: [id: string] }>()
const manager = useManagerStore()
const launchAfter = ref(!props.profile)
type EditorSource = ProfileInput['source'] | 'migration'
const editorSource = ref<EditorSource>(props.profile?.source ?? props.source ?? 'managed')
const importing = computed(() => editorSource.value === 'migration')
const importBusy = ref(false)
const busy = computed(() => importBusy.value || manager.busy.saveProfile)
const defaults: ProfileInput = props.profile
  ? structuredClone(JSON.parse(JSON.stringify(props.profile)))
  : {
      app: 'chatgpt',
      name:
        props.initialName ??
        (props.source === 'default' ? 'ChatGPT A' : 'ChatGPT ' + (manager.profiles.length + 1)),
      note: '',
      color: '#be185d',
      source: props.source ?? 'managed',
      root: props.initialRoot ?? '',
      proxy: { ...(manager.config?.settings.defaultProxy ?? { mode: 'system', url: '' }) },
    }
const form = useForm({
  defaultValues: defaults,
  validators: { onSubmit: ProfileInputSchema },
  onSubmit: async ({ value }) => {
    const profile = await manager.saveProfile(value, props.profile?.id)
    if (!profile) {
      return
    }
    if (launchAfter.value) await manager.action(profile.id, 'start')
    emit('saved', profile.id)
    emit('close')
  },
})
const app = form.useStore((state) => state.values.app)
const source = form.useStore((state) => state.values.source)
const rootPlaceholder = computed(() => source.value === 'managed'
  ? `默认：${manager.config?.settings.defaultRoot || '自动建立独立目录'}（自定义目录须为空）`
  : app.value === 'opencode' ? '选择由 MultiAWE 创建的 OpenCode 资料目录' : '选择包含 desktop-data 和 codex-home 的资料目录',
)
const rootHelp = computed(() => props.profile
  ? '已有实例的资料目录不可修改。'
  : source.value === 'managed'
    ? '留空将自动建立独立目录；选择自定义目录时，该目录必须为空。'
    : '直接使用所选资料目录，并保留已有登录资料。',
)
function selectSource(value: unknown) {
  if (!value) return
  editorSource.value = value as EditorSource
  if (editorSource.value !== 'migration') form.setFieldValue('source', editorSource.value)
}
function imported(id: string) {
  emit('imported', id)
  emit('close')
}
function close() {
  if (!busy.value) emit('close')
}
async function browse() {
  try {
    const path = await chooseDirectory()
    if (path) form.setFieldValue('root', path)
  } catch (reason) {
    toast.error('无法选择资料目录', { description: String(reason) })
  }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value) close() }">
    <DialogContent
      :aria-describedby="undefined"
      :show-close-button="!busy"
      :class="cn('max-h-[90vh] overflow-y-auto sm:max-w-xl', importing && 'gap-4')"
      @escape-key-down="event => { if (busy) event.preventDefault() }"
      @interact-outside="event => { if (busy) event.preventDefault() }"
    >
      <DialogHeader>
        <DialogTitle>{{ profile ? '编辑实例' : '添加实例' }}</DialogTitle>
      </DialogHeader>
      <FieldGroup v-if="!profile">
        <Field>
          <div class="flex items-center gap-1">
            <FieldLabel id="source-label">实例来源</FieldLabel>
            <FieldHelp
              label="实例来源"
              text="新建实例会创建独立资料。历史实例使用已有的独立资料。导入实例从迁移包恢复。源实例沿用原版应用的资料、代理和窗口外观。"
            />
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            :model-value="editorSource"
            :disabled="busy"
            aria-labelledby="source-label"
            @update:model-value="selectSource"
          >
            <ToggleGroupItem value="managed">新建实例</ToggleGroupItem>
            <ToggleGroupItem value="imported">历史实例</ToggleGroupItem>
            <ToggleGroupItem value="migration">导入实例</ToggleGroupItem>
            <ToggleGroupItem value="default">源实例</ToggleGroupItem>
          </ToggleGroup>
        </Field>
      </FieldGroup>
      <InstanceImportForm v-if="importing" v-model:busy="importBusy" @imported="imported" />
      <form v-else id="profile-form" @submit.prevent.stop="form.handleSubmit()">
        <FieldGroup>
          <form.Field v-if="!profile" name="app" v-slot="{ field }">
            <Field>
              <FieldLabel id="app-label">桌面应用</FieldLabel>
              <ToggleGroup type="single" variant="outline" :model-value="field.state.value" aria-labelledby="app-label"
                @update:model-value="(value) => {
                  if (!value) return
                  field.handleChange(value as ProfileInput['app'])
                  form.setFieldValue('name', `${value === 'opencode' ? 'OpenCode' : 'ChatGPT'} ${manager.profiles.length + 1}`)
                }">
                <ToggleGroupItem value="chatgpt">ChatGPT</ToggleGroupItem>
                <ToggleGroupItem value="opencode">OpenCode（实验性）</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription v-if="app === 'opencode'">支持官方 Electron 桌面版，使用内部隔离入口；升级后需重新验证。新实例需要单独配置模型和登录。</FieldDescription>
            </Field>
          </form.Field>
          <form.Field name="name" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="profile-name">实例名称</FieldLabel>
              <Input
                id="profile-name"
                :model-value="field.state.value"
                :aria-invalid="field.state.meta.errors.length > 0"
                :maxlength="40"
                @blur="field.handleBlur"
                @update:model-value="(value) => field.handleChange(String(value))"
              />
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field name="note" v-slot="{ field }">
            <Field>
              <FieldLabel for="profile-note">账号备注</FieldLabel>
              <Input
                id="profile-note"
                :model-value="field.state.value"
                placeholder="例如 工作账号，可留空"
                :maxlength="200"
                @update:model-value="(value) => field.handleChange(String(value))"
              />
            </Field>
          </form.Field>
          <template v-if="source !== 'default'">
            <form.Field name="color" v-slot="{ field }">
              <Field :data-invalid="field.state.meta.errors.length > 0">
                <FieldLabel for="profile-color">图标颜色</FieldLabel>
                <div class="flex items-center gap-3">
                  <input
                    type="color"
                    class="size-9 cursor-pointer border-0 bg-transparent"
                    aria-label="选择图标颜色"
                    :value="field.state.value"
                    @input="(event) => field.handleChange((event.target as HTMLInputElement).value)"
                  />
                  <Input
                    id="profile-color"
                    :model-value="field.state.value"
                    :aria-invalid="field.state.meta.errors.length > 0"
                    @update:model-value="(value) => field.handleChange(String(value))"
                  />
                </div>
                <FieldError :errors="field.state.meta.errors" />
              </Field>
            </form.Field>
            <form.Field name="root" v-slot="{ field }">
              <Field :data-disabled="!!profile">
                <div class="flex items-center gap-1">
                  <FieldLabel for="profile-root">资料目录</FieldLabel>
                  <FieldHelp label="资料目录" :text="rootHelp" />
                </div>
                <InputGroup>
                  <InputGroupInput
                    id="profile-root"
                    :model-value="field.state.value"
                    :disabled="!!profile"
                    :placeholder="rootPlaceholder"
                    :title="profile ? field.state.value : rootPlaceholder"
                    @update:model-value="(value: string | number) => field.handleChange(String(value))"
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      type="button"
                      :disabled="!!profile"
                      aria-label="选择资料目录"
                      @click="browse"
                    >
                      <FolderOpenIcon />
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </form.Field>
            <form.Field name="proxy" v-slot="{ field }">
              <ProxyFields
                :model-value="field.state.value"
                :errors="
                  field.state.meta.errors.map((error) =>
                    typeof error === 'string' ? error : (error?.message ?? '代理配置无效'),
                  )
                "
                @update:model-value="(value) => field.handleChange(value)"
              />
            </form.Field>
          </template>
          <Field v-if="!profile" orientation="horizontal">
            <Checkbox
              id="launch-after"
              :model-value="launchAfter"
              @update:model-value="(value) => (launchAfter = value === true)"
            />
            <FieldLabel for="launch-after">保存后启动</FieldLabel>
          </Field>
        </FieldGroup>
      </form>
      <DialogFooter>
        <Button variant="outline" type="button" :disabled="busy" @click="close">
          取消
        </Button>
        <Button v-if="importing" form="instance-import-form" type="submit" :disabled="busy">
          {{ importBusy ? '导入中…' : '导入并创建实例' }}
        </Button>
        <Button v-else form="profile-form" type="submit" :disabled="busy">
          {{ manager.busy.saveProfile ? '保存中…' : '保存实例' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
