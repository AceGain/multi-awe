<script setup lang="ts">
import { ref } from 'vue'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const props = defineProps<{ question: AssistantQuestion; busy?: boolean }>()
const emit = defineEmits<{ submit: [values: { answer: string | string[] }]; cancel: [] }>()
const answer = ref('')
const selected = ref<string[]>([])
function choose(label: string) {
  if (props.question.selectionMode !== 'multi_select') selected.value = [label]
  else if (selected.value.includes(label)) selected.value = selected.value.filter(value => value !== label)
  else selected.value = [...selected.value, label]
}
function submit() {
  const value = props.question.options?.length
    ? props.question.selectionMode === 'multi_select' ? selected.value : selected.value[0]
    : answer.value.trim()
  if (value?.length && !props.busy) emit('submit', { answer: value })
}
</script>

<template>
  <form class="flex max-w-xl flex-col gap-3 rounded-lg border p-4" @submit.prevent="submit">
    <fieldset :disabled="busy" class="flex min-w-0 flex-col gap-2">
      <legend class="mb-2 text-sm font-medium whitespace-pre-wrap">{{ question.question }}</legend>
      <template v-if="question.options?.length">
        <Button v-for="option in question.options" :key="option.label" type="button" variant="outline"
          class="h-auto flex-col items-start gap-1 whitespace-normal text-left" :aria-pressed="selected.includes(option.label)"
          :class="{ 'border-primary bg-muted': selected.includes(option.label) }" @click="choose(option.label)">
          {{ option.label }}<span v-if="option.description" class="font-normal text-muted-foreground">{{ option.description }}</span>
        </Button>
      </template>
      <Textarea v-else v-model="answer" aria-label="你的回答" placeholder="输入你的回答" />
    </fieldset>
    <div class="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="emit('cancel')">跳过</Button>
      <Button type="submit" size="sm" :disabled="busy || !(question.options?.length ? selected.length : answer.trim())">提交回答</Button>
    </div>
  </form>
</template>
