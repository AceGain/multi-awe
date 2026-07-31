<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { useForm } from '@tanstack/vue-form'
import { toast } from 'vue-sonner'
import type { Profile, Request } from '@multi-awe/shared'
import { FolderOpenIcon } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'

type ExportScope = NonNullable<Extract<Request, { action: 'exportInstance' }>['scope']>

const props = defineProps<{ profile: Profile }>()
const emit = defineEmits<{ close: [] }>()
const manager = useManagerStore()
const busy = ref(false)
const error = ref('')
const required = ({ value }: { value: string }) => value.trim() ? undefined : '请填写此项。'
const validatePassword = ({ value }: { value: string }) => {
  const length = [...value].length
  return length >= 6 && length <= 1024 ? undefined : '迁移包密码须为 6 到 1024 个字符。'
}
const form = useForm({
  defaultValues: { scope: 'login' as ExportScope, path: '', password: '', confirm: '' },
  onSubmit: async ({ value: { scope, path, password } }) => {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      await native<{ message: string }>({ action: 'exportInstance', id: props.profile.id, path, password, scope })
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : '导出未完成，请重试。'
      return
    } finally {
      clearPasswords()
      busy.value = false
    }
    toast.success(scope === 'instance' ? '实例已加密导出' : '登录状态已加密导出', {
      description: '请单独保管迁移密码。恢复时，在添加实例中选择“导入实例”。',
    })
    void manager.refreshLogs().catch(() => {})
    emit('close')
  },
})
const validateConfirm = ({ value }: { value: string }) =>
  value === form.state.values.password ? undefined : '两次输入的密码不一致。'

function clearPasswords() {
  form.setFieldValue('password', '')
  form.setFieldValue('confirm', '')
}

onUnmounted(clearPasswords)

function close() {
  if (!busy.value) emit('close')
}

async function browseFile() {
  try {
    const path = await native<string | null>({ action: 'chooseMigrationFile', save: true })
    if (path) form.setFieldValue('path', path)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value) close() }">
    <DialogContent
      :show-close-button="!busy"
      class="flex max-h-[90dvh] flex-col gap-0 overflow-clip p-0 sm:max-w-xl"
      @escape-key-down="event => { if (busy) event.preventDefault() }"
      @interact-outside="event => { if (busy) event.preventDefault() }"
    >
      <DialogHeader class="min-h-16 shrink-0 justify-center border-b px-6 py-4 pr-14">
        <DialogTitle>导出实例</DialogTitle>
        <DialogDescription>为 {{ profile.name }} 创建加密迁移包。迁移包与密码请分开保管。</DialogDescription>
      </DialogHeader>
      <form
        id="instance-export-form"
        class="min-h-0 overflow-y-auto overscroll-contain px-6 py-5 scroll-py-5 [scrollbar-gutter:stable]"
        @submit.prevent.stop="form.handleSubmit()"
      >
        <FieldGroup>
          <form.Field name="scope" v-slot="{ field }">
            <Field>
              <FieldLabel id="export-scope-label">导出内容</FieldLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                :model-value="field.state.value"
                :disabled="busy"
                aria-labelledby="export-scope-label"
                @update:model-value="value => { if (value === 'login' || value === 'instance') field.handleChange(value) }"
              >
                <ToggleGroupItem value="login">仅登录状态</ToggleGroupItem>
                <ToggleGroupItem value="instance">登录状态和实例</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription v-if="field.state.value === 'instance'">
                保存登录状态、实例备注、图标颜色和本地资料。导出前请先停止此实例。
              </FieldDescription>
              <FieldDescription v-else>保存 ChatGPT 登录状态，可在新的独立实例中恢复。</FieldDescription>
            </Field>
          </form.Field>
          <form.Field name="path" :validators="{ onChange: required, onSubmit: required }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="export-path">保存迁移包</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="export-path"
                  :model-value="field.state.value"
                  :aria-invalid="field.state.meta.errors.length > 0"
                  :disabled="busy"
                  placeholder="选择 .mawemig 文件"
                  @update:model-value="(value: unknown) => field.handleChange(String(value))"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton type="button" :disabled="busy" aria-label="选择保存位置" @click="browseFile">
                    <FolderOpenIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>请为迁移包选择新的文件名。</FieldDescription>
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field name="password" :validators="{ onChange: validatePassword, onSubmit: validatePassword }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="export-password">迁移包密码</FieldLabel>
              <Input
                id="export-password"
                type="password"
                autocomplete="new-password"
                :model-value="field.state.value"
                :disabled="busy"
                :aria-invalid="field.state.meta.errors.length > 0"
                @update:model-value="(value: unknown) => field.handleChange(String(value))"
              />
              <FieldDescription>设置至少 6 个字符的密码，导入时需要使用。</FieldDescription>
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field name="confirm" :validators="{ onChange: validateConfirm, onSubmit: validateConfirm }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="export-confirm">确认密码</FieldLabel>
              <Input
                id="export-confirm"
                type="password"
                autocomplete="new-password"
                :model-value="field.state.value"
                :disabled="busy"
                :aria-invalid="field.state.meta.errors.length > 0"
                @update:model-value="(value: unknown) => field.handleChange(String(value))"
              />
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <FieldError v-if="error">{{ error }}</FieldError>
        </FieldGroup>
      </form>
      <DialogFooter class="shrink-0 border-t px-6 py-4">
        <Button variant="outline" :disabled="busy" @click="close">取消</Button>
        <Button type="submit" form="instance-export-form" :disabled="busy">
          {{ busy ? '导出中…' : '加密导出' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
