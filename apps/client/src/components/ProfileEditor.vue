<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { toast } from 'vue-sonner'
import { useForm } from '@tanstack/vue-form'
import { parseConfig, ProfileInputSchema, type Config, type Profile, type ProfileInput, type Request } from '@multi-awe/shared'
import { FolderOpenIcon } from '@lucide/vue'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import ProxyFields from '@/components/ProxyFields.vue'
import FieldHelp from '@/components/FieldHelp.vue'
import { useManagerStore } from '@/stores/manager'
import { chooseDirectory, native } from '@/services/native'

type ImportScope = NonNullable<Extract<Request, { action: 'importInstance' }>['scope']>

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
const importError = ref('')
const importPath = ref('')
const importPassword = ref('')
const importParts = ref<Array<'login' | 'instance'>>([])
const busy = computed(() => importBusy.value || manager.busy.saveProfile)
const importSelectionValid = computed(() => importParts.value.length > 0)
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
    if (importing.value) {
      await submitImport(value)
      return
    }
    const profile = await manager.saveProfile(value, props.profile?.id)
    if (!profile) return
    if (launchAfter.value) await manager.action(profile.id, 'start')
    emit('saved', profile.id)
    emit('close')
  },
})
const app = form.useStore((state) => state.values.app)
const source = form.useStore((state) => state.values.source)
const rootPlaceholder = computed(() => {
  if (importing.value) return '留空使用默认位置，或输入尚不存在的新目录'
  if (source.value === 'managed') return `默认：${manager.config?.settings.defaultRoot || '自动建立独立目录'}（自定义目录须为空）`
  return app.value === 'opencode' ? '选择由 MultiAWE 创建的 OpenCode 资料目录' : '选择包含 desktop-data 和 codex-home 的资料目录'
})
const rootHelp = computed(() => {
  if (props.profile) return '已有实例的资料目录不可修改。'
  if (importing.value) return '迁移包会恢复到新目录。留空可在默认资料位置自动创建。'
  return source.value === 'managed'
    ? '留空将自动建立独立目录；选择自定义目录时，该目录必须为空。'
    : '直接使用所选资料目录，并保留已有登录资料。'
})
function selectSource(value: unknown) {
  if (!value) return
  editorSource.value = value as EditorSource
  if (editorSource.value === 'migration') {
    form.setFieldValue('app', 'chatgpt')
    form.setFieldValue('source', 'managed')
  } else {
    form.setFieldValue('source', editorSource.value)
  }
}
function updateImportParts(value: unknown) {
  if (!Array.isArray(value)) return
  importParts.value = value.filter((part): part is 'login' | 'instance' => part === 'login' || part === 'instance')
}
function clearPassword() {
  importPassword.value = ''
}
function close() {
  if (!busy.value) emit('close')
}
function focusDialog(event: Event) {
  if (!(event.target instanceof HTMLElement)) return
  event.preventDefault()
  event.target.focus({ preventScroll: true })
}
async function submitImport(value: ProfileInput) {
  importError.value = ''
  if (value.app !== 'chatgpt') {
    importError.value = '迁移包目前只支持导入 ChatGPT 实例。'
    return
  }
  if (!importPath.value.trim()) {
    importError.value = '请选择迁移包文件。'
    return
  }
  if (!importSelectionValid.value) {
    importError.value = '请至少选择一种导入类型。'
    return
  }
  if ([...importPassword.value].length < 6 || [...importPassword.value].length > 1024) {
    importError.value = '迁移包密码须为 6 到 1024 个字符。'
    return
  }
  importBusy.value = true
  try {
    const scope: ImportScope = importParts.value.includes('instance') ? 'package' : 'login'
    const result = await native<{ config: Config; profile: Profile }>({
      action: 'importInstance',
      path: importPath.value.trim(),
      root: value.root,
      name: value.name,
      note: value.note || undefined,
      color: value.color !== defaults.color ? value.color : undefined,
      proxy: value.proxy,
      password: importPassword.value,
      scope,
    })
    manager.config = parseConfig(result.config)
    const profile = result.profile
    if (launchAfter.value && !(await manager.action(profile.id, 'start'))) {
      toast.warning('实例已导入，启动请求失败', { id: 'manager-error', description: manager.error, duration: 8000 })
    } else {
      toast.success('实例已导入')
    }
    void manager.refreshLogs().catch(() => {})
    void manager.refresh()
    emit('imported', profile.id)
    emit('close')
  } catch (reason) {
    importError.value = reason instanceof Error ? reason.message : '导入未完成，请重试。'
  } finally {
    clearPassword()
    importBusy.value = false
  }
}
async function browseFile() {
  try {
    const path = await native<string | null>({ action: 'chooseMigrationFile', save: false })
    if (path) importPath.value = path
  } catch (reason) {
    importError.value = reason instanceof Error ? reason.message : String(reason)
  }
}
async function browse() {
  try {
    const path = await chooseDirectory()
    if (path) form.setFieldValue('root', path)
  } catch (reason) {
    toast.error('无法选择资料目录', { description: String(reason) })
  }
}
onUnmounted(clearPassword)
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value) close() }">
    <DialogContent
      :aria-describedby="undefined"
      :show-close-button="!busy"
      class="flex max-h-[90dvh] flex-col gap-0 overflow-clip p-0 sm:max-w-xl"
      @open-auto-focus="focusDialog"
      @escape-key-down="event => { if (busy) event.preventDefault() }"
      @interact-outside="event => { if (busy) event.preventDefault() }"
    >
      <DialogHeader class="min-h-16 shrink-0 justify-center border-b px-6 py-4 pr-14">
        <DialogTitle>{{ profile ? '编辑实例' : '新增实例' }}</DialogTitle>
      </DialogHeader>
      <form
        id="profile-form"
        class="min-h-0 overflow-y-auto overscroll-contain px-6 py-5 scroll-py-5 [scrollbar-gutter:stable]"
        @submit.prevent.stop="form.handleSubmit()"
      >
        <FieldGroup>
          <Field v-if="!profile">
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
          <form.Field v-if="!profile" name="app" v-slot="{ field }">
            <Field>
              <FieldLabel id="app-label">实例类型</FieldLabel>
              <ToggleGroup type="single" variant="outline" :model-value="field.state.value" aria-labelledby="app-label"
                @update:model-value="(value) => {
                  if (!value) return
                  field.handleChange(value as ProfileInput['app'])
                  form.setFieldValue('name', `${value === 'opencode' ? 'OpenCode' : 'ChatGPT'} ${manager.profiles.length + 1}`)
                }">
                <ToggleGroupItem value="chatgpt">ChatGPT</ToggleGroupItem>
                <ToggleGroupItem value="opencode" :disabled="importing">OpenCode（实验性）</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription v-if="importing">迁移包目前只支持导入 ChatGPT 实例。</FieldDescription>
              <FieldDescription v-else-if="app === 'opencode'">支持官方 Electron 桌面版，使用内部隔离入口；升级后需重新验证。新实例需要单独配置模型和登录。</FieldDescription>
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
            <form.Field v-if="!importing" name="root" v-slot="{ field }">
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
          </template>
          <template v-if="importing">
            <FieldSet :data-invalid="!importSelectionValid">
              <FieldLegend>导入内容</FieldLegend>
              <ToggleGroup
                type="multiple"
                variant="outline"
                class="flex flex-wrap"
                :model-value="importParts"
                :disabled="busy"
                @update:model-value="updateImportParts"
              >
                <ToggleGroupItem value="login">登录状态</ToggleGroupItem>
                <ToggleGroupItem value="instance">实例资料</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>至少选择一项。选择实例资料时会按迁移包内容恢复其依赖的登录配置。</FieldDescription>
              <FieldError v-if="!importSelectionValid" :errors="['请至少选择一种导入类型。']" />
            </FieldSet>
            <Field :data-invalid="!importPath.trim() && !!importError">
              <FieldLabel for="migration-path">资料包</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="migration-path"
                  :model-value="importPath"
                  :disabled="busy"
                  placeholder="选择 .mawemig 文件"
                  @update:model-value="(value: unknown) => { importPath = String(value) }"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton type="button" :disabled="busy" aria-label="选择导入文件" @click="browseFile">
                    <FolderOpenIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>支持 ChatGPT 独立实例的迁移包。</FieldDescription>
            </Field>
            <Field>
              <FieldLabel for="migration-password">导入密码</FieldLabel>
              <Input
                id="migration-password"
                v-model="importPassword"
                type="password"
                autocomplete="off"
                :disabled="busy"
              />
              <FieldDescription>迁移包密码须为 6 到 1024 个字符。</FieldDescription>
            </Field>
            <FieldError v-if="importError" :errors="[importError]" />
          </template>
          <form.Field v-if="importing && source !== 'default'" name="root" v-slot="{ field }">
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
          <form.Field v-if="source !== 'default'" name="proxy" v-slot="{ field }">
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
      <DialogFooter class="shrink-0 border-t px-6 py-4">
        <Button variant="outline" type="button" :disabled="busy" @click="close">
          取消
        </Button>
        <Button form="profile-form" type="submit" :disabled="busy">
          {{ busy ? (importing ? '导入中…' : '保存中…') : (importing ? '导入并创建实例' : '保存实例') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
