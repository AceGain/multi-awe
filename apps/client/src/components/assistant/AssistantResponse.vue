<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { MarkdownDocument } from '@comark/vue'
import type { MarkdownDocument as Document } from 'comark'
import { Table } from '@/components/ui/table'
import AssistantCodeBlock from './AssistantCodeBlock.vue'
import { createResponseParser, responseNode } from './assistant-markdown'

const props = defineProps<{ text: string; streaming: boolean }>()
const document = shallowRef<Document>()
const parse = createResponseParser()
const components = { pre: AssistantCodeBlock, table: Table }

watch(() => [props.text, props.streaming] as const, async ([source, streaming], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  try {
    const next = await parse(source, streaming)
    if (current) document.value = next
  } catch {
    if (current) document.value = undefined
  }
}, { immediate: true })
</script>

<template>
  <Suspense v-if="document">
    <MarkdownDocument :value="document" :components="components" :transform-node="responseNode"
      class="typeset typeset-chat min-w-0 text-sm leading-relaxed" />
  </Suspense>
  <p v-else class="break-words whitespace-pre-wrap text-sm leading-relaxed">{{ text }}</p>
</template>
