<script setup lang="ts">
import { useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Separator } from '@/components/ui/separator'

withDefaults(defineProps<{ title: string; editLabel?: string; editDisabled?: boolean }>(), {
  editLabel: '编辑',
})
const editing = defineModel<boolean>('editing', { default: false })
const headingId = useId()
const editTrigger = useTemplateRef<InstanceType<typeof Button>>('editTrigger')

watch(editing, (open) => {
  if (open || document.activeElement !== document.body) return
  editTrigger.value?.$el?.focus()
}, { flush: 'post' })
</script>

<template>
  <Collapsible v-model:open="editing" as="section" :aria-labelledby="headingId" class="min-w-0">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
      <div class="min-w-[min(10rem,100%)] flex-1">
        <h3 :id="headingId" class="text-sm leading-5 font-semibold">{{ title }}</h3>
        <div v-if="$slots.summary" class="mt-1 wrap-anywhere text-sm leading-5 text-muted-foreground">
          <slot name="summary" />
        </div>
      </div>
      <div v-if="$slots.actions || $slots.editor" class="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
        <slot name="actions" />
        <CollapsibleTrigger v-if="$slots.editor" as-child>
          <Button
            ref="editTrigger"
            type="button"
            variant="ghost"
            size="sm"
            :aria-label="(editing ? '取消编辑' : editLabel) + title"
            :disabled="editDisabled"
          >
            {{ editing ? '取消' : editLabel }}
          </Button>
        </CollapsibleTrigger>
      </div>
    </div>
    <CollapsibleContent v-if="$slots.editor" class="pb-4">
      <slot name="editor" />
    </CollapsibleContent>
    <slot />
    <Separator />
  </Collapsible>
</template>
