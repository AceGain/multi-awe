<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { ChevronRightIcon, CornerDownLeftIcon, HandIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { AssistantPlan, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import AssistantLocalDetails from './AssistantLocalDetails.vue'
import { operationTarget, operationTitle } from './workspace-operation'

const props = defineProps<{
  requestId: string
  local?: LocalRequest
  plan?: Extract<AssistantPlan, { kind: 'form' }>
  error?: string
}>()
const emit = defineEmits<{ allow: [id: string, values: Record<string, AssistantValue>]; deny: [id: string] }>()
const panel = ref<HTMLElement>()
const titleId = useId()
const expanded = ref(false)
const input = computed(() => props.local?.input)
const receipt = computed(() => !!props.local?.decision)
const category = computed(() => {
  const action = input.value
  if (!action) return '操作审批'
  if (action.action === 'agentTool') return { ask_user: '提问', web_search: '网络搜索', web_fetch: '网页访问', multiAwe: '实例管理', skill: '技能', skill_search: '技能', skill_read: '技能' }[action.tool]
  if (action.action === 'runCommand') return '命令执行'
  if (action.action === 'workspaceTool' && ['get_process_output', 'kill_process'].includes(action.tool)) return '后台进程'
  return '文件访问'
})
const title = computed(() => {
  if (receipt.value) return '核对上次操作的执行结果？'
  const action = input.value
  if (!action) return props.plan?.title
  return '允许助手' + operationTitle(action) + '？'
})

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key === 'Escape' && !receipt.value) {
    event.preventDefault()
    emit('deny', props.requestId)
  } else if (event.key === 'Enter' && event.target === panel.value) {
    event.preventDefault()
    emit('allow', props.requestId, props.plan?.values ?? {})
  }
}
onMounted(() => {
  if (document.activeElement === document.body) panel.value?.focus({ preventScroll: true })
})
</script>

<template>
  <section ref="panel" tabindex="-1" :aria-labelledby="titleId" class="min-w-0 outline-none" @keydown="onKeydown">
    <Collapsible v-model:open="expanded" as-child>
      <Card size="sm" class="max-h-[min(65dvh,32rem)] rounded-[0.75rem] shadow-md/8">
        <div class="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain select-text">
          <CardHeader class="gap-1.5">
            <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
              <HandIcon class="size-3.5" aria-hidden="true" />
              {{ category }}
            </div>
            <CardTitle :id="titleId" class="break-words">{{ title }}</CardTitle>
            <CardDescription v-if="local?.reviewReason" class="whitespace-pre-wrap">AI 转交人工审批 · {{ local.reviewReason }}</CardDescription>
            <code v-if="input" dir="auto" class="block max-h-20 overflow-y-auto whitespace-pre-wrap font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">{{ operationTarget(input) }}</code>
            <CardDescription v-if="!receipt && input?.action === 'writeFile'">{{ input.overwrite === false ? '只创建新文件，目标已存在时会停止写入。' : '如果文件已存在，将覆盖其内容。' }}</CardDescription>
            <CardDescription v-else-if="!receipt && input?.action === 'readFile'">文件内容将发送给当前模型。</CardDescription>
            <CardDescription v-else-if="plan?.description">{{ plan.description }}</CardDescription>
          </CardHeader>
          <CardContent v-if="expanded || error">
            <CollapsibleContent>
              <AssistantLocalDetails v-if="input" :input="input" />
              <p v-else class="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{{ plan?.details }}</p>
            </CollapsibleContent>
            <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
          </CardContent>
        </div>
        <CardFooter class="flex-wrap justify-end gap-x-2 gap-y-1">
          <CollapsibleTrigger v-if="input || plan?.details" as-child>
            <Button type="button" variant="ghost" size="sm" class="group mr-auto">
              <ChevronRightIcon data-icon="inline-start" class="group-data-[state=open]:rotate-90" />
              {{ expanded ? '收起详情' : '查看详情' }}
            </Button>
          </CollapsibleTrigger>
          <Button v-if="!receipt" type="button" variant="outline" size="sm" class="rounded-full px-3" @click="emit('deny', requestId)">
            拒绝 <kbd class="rounded-sm bg-muted px-1 text-[0.65rem] text-muted-foreground" aria-hidden="true">Esc</kbd>
          </Button>
          <Button type="button" size="sm" class="rounded-full px-3" @click="emit('allow', requestId, plan?.values ?? {})">
            {{ receipt ? '核对结果' : '允许一次' }} <CornerDownLeftIcon data-icon="inline-end" aria-hidden="true" />
          </Button>
        </CardFooter>
      </Card>
    </Collapsible>
  </section>
</template>
