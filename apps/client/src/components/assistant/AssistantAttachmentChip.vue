<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { DownloadIcon, FileIcon, ImageIcon, XIcon } from '@lucide/vue'
import { formatBytes } from '@multi-awe/shared'
import { isTextAttachment } from '@multi-awe/shared/assistant-attachments'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import type { AssistantAttachment } from '@/services/assistant-attachments'
import { useAssistantStore } from '@/stores/assistant'

const props = defineProps<{ file: AssistantAttachment; removable?: boolean; disabled?: boolean }>()
const emit = defineEmits<{ remove: [] }>()
const assistant = useAssistantStore()
const open = ref(false)
const url = ref('')
const textPreview = ref('')
const error = ref('')
const isImage = computed(() => props.file.mediaType.startsWith('image/'))
const isText = computed(() => isTextAttachment(props.file.mediaType))

watch([open, () => props.file.id], async ([visible], _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  url.value = ''
  textPreview.value = ''
  error.value = ''
  if (!visible) return
  try {
    const data = await assistant.preview(props.file)
    if (!active) return
    if (isText.value) {
      const bytes = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), char => char.charCodeAt(0))
      textPreview.value = new TextDecoder().decode(bytes)
    }
    url.value = data
  } catch (reason) {
    if (active) error.value = reason instanceof Error ? reason.message : '读取附件失败。'
  }
})
</script>

<template>
  <div class="inline-flex min-w-0 max-w-full items-center gap-0.5">
    <Dialog v-model:open="open">
      <DialogTrigger as-child>
        <Button type="button" variant="outline" size="xs" class="min-w-0 max-w-64" :disabled="disabled" :aria-label="`查看附件 ${file.name}`">
          <component :is="isImage ? ImageIcon : FileIcon" data-icon="inline-start" />
          <span class="truncate">{{ file.name }}</span>
        </Button>
      </DialogTrigger>
      <DialogContent class="flex max-h-[calc(100svh-2rem)] flex-col overflow-y-auto sm:max-w-xl">
        <DialogHeader class="shrink-0">
          <DialogTitle class="break-all pe-6">{{ file.name }}</DialogTitle>
          <DialogDescription>{{ file.mediaType }} · {{ formatBytes(file.size) }}</DialogDescription>
        </DialogHeader>
        <p v-if="error" class="text-destructive" role="alert">{{ error }}</p>
        <p v-else-if="!url" class="text-muted-foreground" role="status">正在读取附件…</p>
        <img v-else-if="isImage" :src="url" :alt="file.name" class="mx-auto min-h-12 max-w-full object-scale-down">
        <pre v-else-if="isText" class="min-h-12 overflow-auto whitespace-pre-wrap break-all rounded-md border p-3 text-sm">{{ textPreview }}</pre>
        <DialogFooter v-if="url" class="shrink-0">
          <Button as-child variant="outline" size="sm">
            <a :href="url" :download="file.name"><DownloadIcon data-icon="inline-start" />下载附件</a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Button
      v-if="removable" type="button" variant="ghost" size="icon-xs" :disabled="disabled"
      :aria-label="`移除附件 ${file.name}`" @click="emit('remove')"
    ><XIcon /></Button>
  </div>
</template>
