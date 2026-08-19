<script setup lang="ts">
import {
  CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader,
  CodeBlockLine, CodeBlockTitle, CodeBlockToken, useHighlightedCode,
} from '@/components/ui/code-block'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ source: string; language?: string }>()
const lines = useHighlightedCode(() => props.source, () => props.language ?? '')
</script>

<template>
  <CodeBlock size="sm">
    <CodeBlockHeader>
      <CodeBlockTitle>{{ language || '文本' }}</CodeBlockTitle>
      <CodeBlockActions>
        <CodeBlockCopyButton :value="source" title="复制原文" />
      </CodeBlockActions>
    </CodeBlockHeader>
    <CodeBlockContent>
      <CodeBlockLine v-for="(line, index) in lines" :key="index">
        <CodeBlockToken v-for="(token, i) in line" :key="i" :token="token" />
      </CodeBlockLine>
    </CodeBlockContent>
  </CodeBlock>
</template>
