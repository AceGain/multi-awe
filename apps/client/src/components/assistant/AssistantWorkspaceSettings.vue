<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core'
import { useForm } from '@tanstack/vue-form'
import { FolderOpenIcon } from '@lucide/vue'
import { computed, onMounted, ref, useId } from 'vue'
import SettingsRow from '@/components/SettingsRow.vue'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { chooseDirectory } from '@/services/native'

type WorkspaceSettings = { directory: string | null; defaultDirectory: string }

const inputId = useId()
const hintId = useId()
const config = ref<WorkspaceSettings>()
const editing = ref(false)
const loading = ref(true)
const browsing = ref(false)
const saving = ref(false)
const busy = computed(() => loading.value || browsing.value || saving.value)
const error = ref('')
const notice = ref('')
const form = useForm({
  defaultValues: { directory: '' },
  onSubmit: ({ value }) => save(value.directory.trim() || null),
})

function accept(settings: WorkspaceSettings) {
  config.value = settings
  form.reset({ directory: settings.directory ?? settings.defaultDirectory })
}

function setEditing(open: boolean) {
  if (!config.value || busy.value) return
  form.reset({ directory: config.value.directory ?? config.value.defaultDirectory })
  error.value = ''
  if (open) notice.value = ''
  editing.value = open
}

function report(reason: unknown) {
  error.value = (reason as { message?: string } | null)?.message ?? String(reason)
}

function updateDirectory(value: string) {
  form.setFieldValue('directory', value)
  error.value = ''
  notice.value = ''
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    accept(await invoke<WorkspaceSettings>('assistant_workspace_settings'))
  } catch (reason) {
    report(reason)
  } finally {
    loading.value = false
  }
}

async function browse() {
  browsing.value = true
  try {
    const directory = await chooseDirectory()
    if (directory) updateDirectory(directory)
  } catch (reason) {
    report(reason)
  } finally {
    browsing.value = false
  }
}

async function save(directory: string | null) {
  if (busy.value) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    accept(await invoke<WorkspaceSettings>('assistant_workspace_save', { directory }))
    notice.value = '助手目录已保存，重启 MultiAWE 后生效。'
    editing.value = false
  } catch (reason) {
    report(reason)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <SettingsRow
    title="助手目录"
    :editing="editing"
    :edit-disabled="busy"
    @update:editing="setEditing"
  >
    <template #summary>
      <p v-if="config" class="select-text">{{ config.directory ?? config.defaultDirectory }}</p>
      <p v-else-if="loading" role="status">正在读取助手目录…</p>
      <FieldError v-else-if="error" :errors="[error]" />
      <p v-if="notice" role="status" class="mt-1 text-success">{{ notice }}</p>
    </template>
    <template v-if="!config && !loading" #actions>
      <Button size="sm" variant="ghost" :disabled="busy" @click="load">重新读取</Button>
      <Button size="sm" variant="ghost" :disabled="busy" @click="save(null)">恢复默认</Button>
    </template>
    <template v-if="config" #editor>
      <form @submit.prevent="form.handleSubmit()">
        <FieldGroup class="grid items-start gap-x-3 gap-y-2 @min-[32rem]/settings:grid-cols-[minmax(0,1fr)_auto]">
          <form.Field name="directory" v-slot="{ field }">
            <Field :data-invalid="!!error" :data-disabled="busy" class="min-w-0 gap-2">
              <FieldLabel :for="inputId" class="sr-only">助手目录</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  :id="inputId"
                  :model-value="field.state.value"
                  :placeholder="config.defaultDirectory"
                  :aria-describedby="hintId"
                  :aria-invalid="!!error"
                  :disabled="busy"
                  @update:model-value="updateDirectory(String($event))"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="选择助手目录" title="选择助手目录" :disabled="busy" @click="browse">
                    <FolderOpenIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription :id="hintId">文件工具在此解析相对路径，命令默认在此运行。留空使用默认目录。</FieldDescription>
              <FieldError v-if="error" :errors="[error]" />
            </Field>
            <div class="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" :disabled="busy || !config.directory" @click="save(null)">
                恢复默认
              </Button>
              <Button type="submit" variant="outline" :disabled="busy || field.state.value.trim() === (config.directory ?? config.defaultDirectory)">
                {{ saving ? '保存中…' : '保存目录' }}
              </Button>
            </div>
          </form.Field>
        </FieldGroup>
      </form>
    </template>
  </SettingsRow>
</template>
