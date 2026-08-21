<script setup lang="ts">
import { invoke } from '@tauri-apps/api/core'
import { useForm } from '@tanstack/vue-form'
import { FolderOpenIcon } from '@lucide/vue'
import { computed, onMounted, ref, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { chooseDirectory } from '@/services/native'

type WorkspaceSettings = { directory: string | null; defaultDirectory: string }

const titleId = useId()
const inputId = useId()
const hintId = useId()
const config = ref<WorkspaceSettings>()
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
  } catch (reason) {
    report(reason)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section :aria-labelledby="titleId" class="flex min-w-0 flex-col gap-3">
    <h2 :id="titleId" class="text-lg font-semibold">助手设置</h2>
    <form v-if="config" @submit.prevent="form.handleSubmit()">
      <FieldGroup class="gap-3">
        <form.Field name="directory" v-slot="{ field }">
          <Field :data-invalid="!!error" :data-disabled="busy">
            <FieldLabel :for="inputId">助手目录</FieldLabel>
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
                <InputGroupButton aria-label="选择助手目录" title="选择助手目录" :disabled="busy" @click="browse">
                  <FolderOpenIcon data-icon="inline-start" />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription :id="hintId">用于文件工具的相对路径和命令的默认工作目录。留空使用默认目录。</FieldDescription>
            <FieldError v-if="error" :errors="[error]" />
          </Field>
          <Field orientation="horizontal" class="flex-wrap">
            <Button size="sm" type="submit" :disabled="busy || field.state.value.trim() === (config.directory ?? config.defaultDirectory)">
              {{ saving ? '保存中…' : '保存目录' }}
            </Button>
            <Button size="sm" type="button" variant="outline" :disabled="busy || !config.directory" @click="save(null)">
              恢复默认
            </Button>
          </Field>
        </form.Field>
      </FieldGroup>
    </form>
    <p v-else-if="loading" role="status" class="text-sm text-muted-foreground">正在读取助手目录…</p>
    <div v-else class="flex flex-wrap items-center gap-2">
      <FieldError v-if="error" :errors="[error]" class="w-full" />
      <Button size="sm" variant="outline" :disabled="busy" @click="load">重新读取</Button>
      <Button size="sm" variant="outline" :disabled="busy" @click="save(null)">恢复默认</Button>
    </div>
    <p v-if="notice" role="status" class="text-sm text-muted-foreground">{{ notice }}</p>
  </section>
</template>
