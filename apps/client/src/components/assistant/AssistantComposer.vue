<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ArrowUpIcon, ChevronDownIcon, LoaderCircleIcon, PlusIcon, SquareIcon } from '@lucide/vue'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { attachmentAccept } from '@/services/assistant-attachments'
import type { Effort, PermissionMode } from '@/services/assistant-conversation'
import { useAssistantStore, type AssistantCatalogModel } from '@/stores/assistant'
import AssistantAttachmentChip from './AssistantAttachmentChip.vue'

const emit = defineEmits<{ send: [] }>()
const assistant = useAssistantStore()
const picker = ref<HTMLInputElement>()
const modelOpen = ref(false)
const catalog = ref<AssistantCatalogModel[]>([])
const loading = ref(false)
const catalogError = ref('')
const query = ref('')
const locked = computed(() => assistant.connecting || !assistant.model?.configured || assistant.busy || !!assistant.pending)
const manualId = computed(() => {
  const id = query.value.trim()
  return /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,239}$/.test(id) && !catalog.value.some(entry => entry.id === id) ? id : undefined
})
const reasoningLabel = computed(() => assistant.reasoningMode === 'toggle' ? '思考模式' : '推理强度')
const permissions = [
  { id: 'manual', label: '请求审批' }, { id: 'auto', label: '自动审批' }, { id: 'full', label: '完全访问' },
]
let request: AbortController | undefined
onBeforeUnmount(() => request?.abort())

async function openModels() {
  if (locked.value) return
  request?.abort()
  const current = new AbortController()
  request = current
  modelOpen.value = true
  query.value = ''
  catalogError.value = ''
  loading.value = true
  const ids = new Set([assistant.activeModelId, assistant.model?.modelId].filter((id): id is string => !!id))
  catalog.value = Array.from(ids, id => ({ id }))
  try {
    const models = await assistant.listConversationModels(current.signal)
    if (request === current) catalog.value = [...models, ...[...ids].filter(id => !models.some(m => m.id === id)).map(id => ({ id }))]
  } catch (error) {
    if (!current.signal.aborted) catalogError.value = error instanceof Error ? error.message : '获取模型列表失败。'
  } finally {
    if (request === current) loading.value = false
  }
}

function choose(id: string) {
  assistant.selectModel(id)
  modelOpen.value = false
}

function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length) void assistant.attach(files)
}
function keydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (assistant.canSend) emit('send')
}
</script>

<template>
  <form class="@container/composer min-w-0" @submit.prevent="emit('send')">
    <input ref="picker" type="file" hidden multiple :accept="attachmentAccept" @change="pickFiles">
    <InputGroup class="rounded-[0.5rem] bg-card shadow-md/8 dark:bg-card">
      <InputGroupAddon v-if="assistant.attachments.length" align="block-start" class="max-h-24 flex-wrap overflow-y-auto px-3">
        <AssistantAttachmentChip
          v-for="file in assistant.attachments" :key="file.id" :file="file" removable :disabled="locked"
          @remove="assistant.removeAttachment(file.id)"
        />
      </InputGroupAddon>
      <InputGroupTextarea
        v-model="assistant.draft" rows="1" aria-label="发给助手的指令" class="max-h-40 min-h-11 px-3.5 pt-3 pb-1"
        :placeholder="assistant.hasPendingAction ? '请先完成对话中的操作' : '发给助手的指令'"
        :disabled="!assistant.sessionReady" @keydown="keydown"
      />
      <InputGroupAddon align="block-end" class="composer-toolbar flex-wrap gap-1 px-2 pt-0 pb-2">
        <div class="flex items-center gap-0.5">
          <InputGroupButton type="button" data-composer-control :disabled="locked" :aria-busy="assistant.uploading"
            aria-label="添加附件" title="添加附件" aria-haspopup="dialog" @click="picker?.click()">
            <LoaderCircleIcon v-if="assistant.uploading" class="animate-spin" aria-hidden="true" />
            <PlusIcon v-else aria-hidden="true" />
            <span>附件</span>
          </InputGroupButton>
          <NativeSelect
            size="sm" data-composer-control aria-label="权限" :model-value="assistant.permission" :disabled="locked" @click.stop
            @update:model-value="value => assistant.selectPermission(value as PermissionMode)"
          >
            <NativeSelectOption v-for="item in permissions" :key="item.id" :value="item.id">{{ item.label }}</NativeSelectOption>
          </NativeSelect>
        </div>
        <div class="ml-auto flex min-w-0 max-w-full items-center gap-0.5">
          <InputGroupButton
            type="button" data-composer-control class="min-w-0 shrink" :title="assistant.activeModelId" :disabled="locked"
            aria-label="切换模型" aria-haspopup="dialog" :aria-expanded="modelOpen" @click="openModels"
          >
            <span class="max-w-[clamp(4rem,23cqi,12rem)] truncate">{{ assistant.activeModelId || '默认模型' }}</span><ChevronDownIcon aria-hidden="true" />
          </InputGroupButton>
          <NativeSelect
            size="sm" data-composer-control class="shrink-0" :aria-label="reasoningLabel" :model-value="assistant.activeEffort"
            :disabled="locked || assistant.reasoningMode === 'none'" :title="assistant.reasoningMode === 'none' ? '当前模型未提供推理强度设置' : reasoningLabel"
            @click.stop @update:model-value="value => assistant.selectEffort(value as Effort)"
          >
            <NativeSelectOption v-for="item in assistant.effortOptions" :key="item.id" :value="item.id">{{ assistant.reasoningMode === 'toggle' ? item.label : '推理 · ' + item.label }}</NativeSelectOption>
          </NativeSelect>
          <InputGroupButton v-if="assistant.canStop" type="button" variant="outline" size="icon-sm" class="ml-1 rounded-[0.25rem]" :aria-label="assistant.waitingForRuntime ? '取消发送' : assistant.generating ? '停止生成' : '停止本机操作'" @click="assistant.stop()">
            <SquareIcon />
          </InputGroupButton>
          <InputGroupButton v-else type="submit" variant="default" size="icon-sm" class="ml-1 rounded-[0.25rem] disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100" aria-label="发送" :disabled="!assistant.canSend">
            <ArrowUpIcon />
          </InputGroupButton>
        </div>
      </InputGroupAddon>
    </InputGroup>
    <p v-if="assistant.uploadError || assistant.storageError" role="alert" class="mt-1 max-h-16 overflow-auto rounded-[0.25rem] bg-background px-2 py-1 text-sm text-destructive">
      {{ assistant.uploadError || assistant.storageError }}
    </p>
  </form>
  <CommandDialog v-model:open="modelOpen" title="切换模型" description="从供应商列表选择，或输入模型 ID。">
    <CommandInput placeholder="搜索或输入模型 ID…" aria-label="搜索或输入模型 ID" @input="query = ($event.target as HTMLInputElement).value" />
    <CommandList>
      <p v-if="loading" role="status" class="px-3 py-2 text-sm text-muted-foreground">正在读取模型列表…</p>
      <p v-if="catalogError" role="status" class="px-3 py-2 text-sm text-muted-foreground">{{ catalogError }}</p>
      <CommandEmpty>没有匹配的模型</CommandEmpty>
      <CommandGroup>
        <CommandItem v-if="manualId" :value="manualId" @select="choose(manualId!)">使用 {{ manualId }}</CommandItem>
        <CommandItem v-for="entry in catalog" :key="entry.id" :value="entry.id" @select="choose(entry.id)">
          <span class="flex min-w-0 flex-col">
            <span class="truncate">{{ entry.label ?? entry.id }}</span>
            <span v-if="entry.label && entry.label !== entry.id" class="truncate text-xs text-muted-foreground">{{ entry.id }}</span>
          </span>
        </CommandItem>
      </CommandGroup>
    </CommandList>
  </CommandDialog>
</template>

<style scoped>
.composer-toolbar {
  --control-padding: 0.375rem;
  --control-gap: 0.25rem;
  --control-icon-size: 0.875rem;
}

.composer-toolbar :deep([data-composer-control]) {
  height: 2rem;
  gap: var(--control-gap);
  padding: 0 var(--control-padding);
  border-color: transparent;
  border-radius: 0.25rem;
  background: transparent;
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.25rem;
  color: var(--muted-foreground);
  box-shadow: none;
  transition-property: background-color, color;
}

.composer-toolbar :deep([data-composer-control]:enabled:is(:hover, [aria-expanded="true"])) {
  background: var(--muted);
  color: var(--foreground);
}

.composer-toolbar :deep([data-composer-control]:focus-visible) {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.composer-toolbar :deep(select[data-composer-control]) {
  field-sizing: content;
  width: auto;
  padding-inline-end: calc(var(--control-padding) + var(--control-gap) + var(--control-icon-size));
  cursor: pointer;
}

.composer-toolbar :deep([data-composer-control] > svg),
.composer-toolbar :deep([data-slot="native-select-icon"]) {
  width: var(--control-icon-size);
  height: var(--control-icon-size);
}

.composer-toolbar :deep([data-slot="native-select-icon"]) {
  inset-inline-end: calc(var(--control-padding) + 1px);
}

.composer-toolbar :deep(select:enabled:hover + [data-slot="native-select-icon"]) {
  color: var(--foreground);
}
</style>
