<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { useForm } from '@tanstack/vue-form'
import { toast } from 'vue-sonner'
import { parseConfig, type Config, type Profile } from '@multi-awe/shared'
import { FolderOpenIcon } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Button } from '@/components/ui/button'
import { native, chooseDirectory } from '@/services/native'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{ profile?: Profile }>()
const emit = defineEmits<{ close: []; imported: [id: string] }>()
const manager = useManagerStore()
const exporting = !!props.profile
const busy = ref(false)
const error = ref('')
let suffix = 1
while (manager.profiles.some(p => p.name === `ChatGPT 导入 ${suffix}`)) suffix++
const required = ({ value }: { value: string }) => value.trim() ? undefined : '请填写此项。'
const validatePassword = ({ value }: { value: string }) => [...value].length >= 16 && [...value].length <= 1024 ? undefined : '密码须为 16 到 1024 个字符。'
const form = useForm({
  defaultValues: { path: '', root: '', name: `ChatGPT 导入 ${suffix}`, password: '', confirm: '' },
  onSubmit: async ({ value }) => {
    if (busy.value) return
    busy.value = true
    error.value = ''
    let importedId: string | undefined
    try {
      if (exporting) {
        await native<{ message: string }>({ action: 'exportLogin', id: props.profile!.id, path: value.path, password: value.password })
        toast.success('登录状态已加密导出', { description: '请单独保管迁移密码，在另一台电脑的实例列表中选择“导入登录状态”。' })
      } else {
        const result = await native<{ config: Config; profile: Profile }>({ action: 'importLogin', path: value.path, root: value.root, name: value.name, password: value.password })
        manager.config = parseConfig(result.config)
        importedId = result.profile.id
        toast.success('登录状态已导入', { description: '新实例已创建。核对代理设置后启动，确认账号与连接。' })
      }
      // Refreshes cannot turn a completed import/export into a retryable failure.
      void manager.refreshLogs().catch(() => {})
      void manager.refresh()
    } catch (reason) {
      error.value = reason instanceof Error ? reason.message : '迁移未完成，请重试。'
      return
    } finally {
      clearSecrets()
      busy.value = false
    }
    if (importedId) emit('imported', importedId)
    emit('close')
  },
})
const validateConfirm = ({ value }: { value: string }) => value === form.state.values.password ? undefined : '两次输入的密码不一致。'
function clearSecrets() {
  form.setFieldValue('password', '')
  form.setFieldValue('confirm', '')
}
function close() { if (!busy.value) { clearSecrets(); emit('close') } }
onUnmounted(clearSecrets)
async function browseFile() {
  try {
    const path = await native<string | null>({ action: 'chooseMigrationFile', save: exporting })
    if (path) form.setFieldValue('path', path)
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason) }
}
async function browseParent() {
  try {
    const parent = await chooseDirectory()
    if (parent) form.setFieldValue('root', `${parent.replace(/[\\/]$/, '')}\\ChatGPT-${Date.now()}`)
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason) }
}
</script>

<template>
  <Dialog :open="true" @update:open="value => { if (!value) close() }">
    <DialogContent :show-close-button="!busy" class="max-h-[90vh] overflow-y-auto sm:max-w-xl" @escape-key-down="event => { if (busy) event.preventDefault() }" @interact-outside="event => { if (busy) event.preventDefault() }">
      <DialogHeader>
        <DialogTitle>{{ exporting ? `导出 ${profile?.name} 的登录状态` : '导入登录状态' }}</DialogTitle>
        <DialogDescription>
          {{ exporting ? '加密保存此 ChatGPT 实例的登录状态，原实例保持不变。迁移包与密码请分开保管。' : '从迁移包恢复 ChatGPT 登录状态，自动创建并接入新实例。支持之前导出的 .mawemig 迁移包。' }}
        </DialogDescription>
      </DialogHeader>
      <form id="login-migration-form" @submit.prevent.stop="form.handleSubmit()">
        <FieldGroup>
          <form.Field name="path" :validators="{ onChange: required }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="migration-path">{{ exporting ? '保存迁移包' : '迁移包文件' }}</FieldLabel>
              <InputGroup>
                <InputGroupInput id="migration-path" :model-value="field.state.value" :aria-invalid="field.state.meta.errors.length > 0" :disabled="busy" placeholder="选择 .mawemig 文件" @update:model-value="(value: unknown) => field.handleChange(String(value))" />
                <InputGroupAddon align="inline-end"><InputGroupButton type="button" :disabled="busy" aria-label="选择迁移包文件" @click="browseFile"><FolderOpenIcon /></InputGroupButton></InputGroupAddon>
              </InputGroup>
              <FieldDescription v-if="exporting">请选择新文件名，已有迁移包不会被覆盖。</FieldDescription>
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <template v-if="!exporting">
            <form.Field name="name" :validators="{ onChange: required }" v-slot="{ field }">
              <Field :data-invalid="field.state.meta.errors.length > 0">
                <FieldLabel for="migration-name">新实例名称</FieldLabel>
                <Input id="migration-name" :model-value="field.state.value" :maxlength="40" :disabled="busy" :aria-invalid="field.state.meta.errors.length > 0" @update:model-value="(value: unknown) => field.handleChange(String(value))" />
                <FieldError :errors="field.state.meta.errors" />
              </Field>
            </form.Field>
            <form.Field name="root" v-slot="{ field }">
              <Field>
                <FieldLabel for="migration-root">新资料目录</FieldLabel>
                <InputGroup>
                  <InputGroupInput id="migration-root" :model-value="field.state.value" :disabled="busy" placeholder="留空自动建立独立目录" @update:model-value="(value: unknown) => field.handleChange(String(value))" />
                  <InputGroupAddon align="inline-end"><InputGroupButton type="button" :disabled="busy" aria-label="选择资料的父目录" @click="browseParent"><FolderOpenIcon /></InputGroupButton></InputGroupAddon>
                </InputGroup>
                <FieldDescription>自定义目录须尚不存在；选择文件夹时会在其中建议一个新子目录。</FieldDescription>
              </Field>
            </form.Field>
          </template>
          <form.Field name="password" :validators="{ onChange: validatePassword }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="migration-password">迁移包密码</FieldLabel>
              <Input id="migration-password" type="password" :autocomplete="exporting ? 'new-password' : 'off'" :model-value="field.state.value" :disabled="busy" :maxlength="1024" :aria-invalid="field.state.meta.errors.length > 0" @update:model-value="(value: unknown) => field.handleChange(String(value))" />
              <FieldDescription>{{ exporting ? '设置至少 16 个字符的密码，导入时需要使用。' : '输入导出此迁移包时设置的密码。' }}</FieldDescription>
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field v-if="exporting" name="confirm" :validators="{ onChange: validateConfirm, onSubmit: validateConfirm }" v-slot="{ field }">
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel for="migration-confirm">确认密码</FieldLabel>
              <Input id="migration-confirm" type="password" autocomplete="new-password" :model-value="field.state.value" :disabled="busy" :maxlength="1024" :aria-invalid="field.state.meta.errors.length > 0" @update:model-value="(value: unknown) => field.handleChange(String(value))" />
              <FieldError :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <FieldDescription>迁移范围为 ChatGPT 独立实例的登录状态；本地历史、插件和代理需另行配置。切换设备前建议仅停止来源实例，保留原登录。</FieldDescription>
          <FieldError v-if="error">{{ error }}</FieldError>
        </FieldGroup>
      </form>
      <DialogFooter>
        <Button variant="outline" :disabled="busy" @click="close">取消</Button>
        <Button type="submit" form="login-migration-form" :disabled="busy">{{ busy ? '正在处理…' : exporting ? '加密导出' : '导入并创建实例' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
