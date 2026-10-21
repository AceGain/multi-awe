<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { useForm } from '@tanstack/vue-form'
import { toast } from 'vue-sonner'
import { parseConfig, type Config, type Profile, type Request } from '@multi-awe/shared'
import { FolderOpenIcon } from '@lucide/vue'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { chooseDirectory, native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'

type ImportScope = NonNullable<Extract<Request, { action: 'importInstance' }>['scope']>

const busy = defineModel<boolean>('busy', { required: true })
const emit = defineEmits<{ imported: [id: string] }>()
const manager = useManagerStore()
const error = ref('')
let suffix = 1
while (manager.profiles.some((profile) => profile.name === `ChatGPT 导入 ${suffix}`)) suffix++

const required = ({ value }: { value: string }) => value.trim() ? undefined : '请填写此项。'
const validatePassword = ({ value }: { value: string }) => {
  const length = [...value].length
  return length >= 16 && length <= 1024 ? undefined : '迁移包密码须为 16 到 1024 个字符。'
}
const form = useForm({
  defaultValues: { scope: 'package' as ImportScope, path: '', root: '', name: `ChatGPT 导入 ${suffix}`, password: '' },
  onSubmit: async ({ value }) => {
    if (busy.value) return
    busy.value = true
    error.value = ''
    let importedId: string
    try {
      const result = await native<{ config: Config; profile: Profile }>({ action: 'importInstance', ...value })
      manager.config = parseConfig(result.config)
      importedId = result.profile.id
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : '导入未完成，请重试。'
      return
    } finally {
      clearPassword()
      busy.value = false
    }
    toast.success('实例已导入', { description: '启动前可在实例详情核对代理设置。' })
    void manager.refreshLogs().catch(() => {})
    void manager.refresh()
    emit('imported', importedId)
  },
})

function clearPassword() {
  form.setFieldValue('password', '')
}

onUnmounted(clearPassword)

async function browseFile() {
  try {
    const path = await native<string | null>({ action: 'chooseMigrationFile', save: false })
    if (path) form.setFieldValue('path', path)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  }
}

async function browseParent() {
  try {
    const parent = await chooseDirectory()
    if (parent) form.setFieldValue('root', `${parent.replace(/[\\/]$/, '')}\\ChatGPT-${Date.now()}`)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  }
}
</script>

<template>
  <form id="instance-import-form" @submit.prevent.stop="form.handleSubmit()">
    <FieldGroup class="gap-4">
      <form.Field name="path" :validators="{ onChange: required, onSubmit: required }" v-slot="{ field }">
        <Field :data-invalid="field.state.meta.errors.length > 0">
          <FieldLabel for="migration-path">迁移包文件</FieldLabel>
          <InputGroup>
            <InputGroupInput
              id="migration-path"
              :model-value="field.state.value"
              :aria-invalid="field.state.meta.errors.length > 0"
              :disabled="busy"
              placeholder="选择 .mawemig 文件"
              @update:model-value="(value: unknown) => field.handleChange(String(value))"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton type="button" :disabled="busy" aria-label="选择迁移包文件" @click="browseFile">
                <FolderOpenIcon />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>支持 ChatGPT 独立实例的迁移包，包括以前导出的登录状态。</FieldDescription>
          <FieldError :errors="field.state.meta.errors" />
        </Field>
      </form.Field>
      <form.Field name="scope" v-slot="{ field }">
        <Field>
          <FieldLabel id="import-scope-label">导入内容</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            :model-value="field.state.value"
            :disabled="busy"
            aria-labelledby="import-scope-label"
            @update:model-value="value => { if (value === 'package' || value === 'login') field.handleChange(value) }"
          >
            <ToggleGroupItem value="package">按迁移包内容</ToggleGroupItem>
            <ToggleGroupItem value="login">仅登录状态</ToggleGroupItem>
          </ToggleGroup>
          <FieldDescription v-if="field.state.value === 'package'">恢复登录状态，以及迁移包中的实例备注、图标颜色和资料。</FieldDescription>
          <FieldDescription v-else>恢复登录状态，并建立新的独立资料目录。</FieldDescription>
        </Field>
      </form.Field>
      <form.Field name="password" :validators="{ onChange: validatePassword, onSubmit: validatePassword }" v-slot="{ field }">
        <Field :data-invalid="field.state.meta.errors.length > 0">
          <FieldLabel for="migration-password">迁移包密码</FieldLabel>
          <Input
            id="migration-password"
            type="password"
            autocomplete="off"
            :model-value="field.state.value"
            :disabled="busy"
            :aria-invalid="field.state.meta.errors.length > 0"
            @update:model-value="(value: unknown) => field.handleChange(String(value))"
          />
          <FieldError :errors="field.state.meta.errors" />
        </Field>
      </form.Field>
      <form.Field name="name" :validators="{ onChange: required, onSubmit: required }" v-slot="{ field }">
        <Field :data-invalid="field.state.meta.errors.length > 0">
          <FieldLabel for="migration-name">新实例名称</FieldLabel>
          <Input
            id="migration-name"
            :model-value="field.state.value"
            :maxlength="40"
            :disabled="busy"
            :aria-invalid="field.state.meta.errors.length > 0"
            @update:model-value="(value: unknown) => field.handleChange(String(value))"
          />
          <FieldError :errors="field.state.meta.errors" />
        </Field>
      </form.Field>
      <form.Field name="root" v-slot="{ field }">
        <Field>
          <FieldLabel for="migration-root">新资料目录</FieldLabel>
          <InputGroup>
            <InputGroupInput
              id="migration-root"
              :model-value="field.state.value"
              :disabled="busy"
              placeholder="留空自动建立独立目录"
              @update:model-value="(value: unknown) => field.handleChange(String(value))"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton type="button" :disabled="busy" aria-label="选择资料的父目录" @click="browseParent">
                <FolderOpenIcon />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          <FieldDescription>自定义目录须尚不存在。选择文件夹时会在其中建议一个新子目录。</FieldDescription>
        </Field>
      </form.Field>
      <FieldError v-if="error">{{ error }}</FieldError>
    </FieldGroup>
  </form>
</template>
