<script setup lang="ts">
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, ClockIcon, LoaderCircleIcon, XIcon } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { AssistantPlan, AssistantToolOutput, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import AssistantActionForm from './AssistantActionForm.vue'
import AssistantQuestionForm from './AssistantQuestion.vue'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'
import AssistantLocalDetails from './AssistantLocalDetails.vue'
import { operationTarget, operationTitle } from './workspace-operation'

defineProps<{
  plan?: AssistantPlan
  busy?: boolean
  revision?: number
  error?: string
  local?: LocalRequest
  question?: AssistantQuestion
}>()
const emit = defineEmits<{ submit: [values: Record<string, AssistantValue>]; cancel: [] }>()
const statuses = {
  ok: { label: '已完成', icon: CheckIcon },
  pending: { label: '等待状态确认', icon: ClockIcon },
  error: { label: '操作失败', icon: CircleAlertIcon },
  cancelled: { label: '已取消', icon: XIcon },
}

function approvalLabel(approval: NonNullable<AssistantToolOutput['approval']>) {
  if (approval.audit?.source === 'user') return approval.approved ? '用户已确认' : '用户已拒绝'
  if (approval.audit?.source === 'host') return '审批已失效'
  if (approval.approved) return 'AI 已批准'
  return approval.audit ? 'AI 未批准' : 'AI 转交人工审批'
}

function localResult(data: AssistantToolOutput['data']) {
  if (typeof data === 'string') return data
  if (!data || typeof data !== 'object') return ''
  if ('encoding' in data && data.encoding === 'base64') {
    const bytes = 'bytes' in data && typeof data.bytes === 'number' ? ` · ${data.bytes} 字节` : ''
    if ('content' in data && typeof data.content === 'string') {
      return data.content.length ? `Base64${bytes}\n${data.content}` : 'Base64 · 空文件（0 字节）'
    }
    const written = 'bytes' in data && data.bytes === 0 ? '已写入空文件（0 字节）' : '已写入文件' + bytes
    return 'path' in data && typeof data.path === 'string' ? written + '\n' + data.path : written
  }
  if ('content' in data && typeof data.content === 'string') return data.content || '（空文件）'
  if ('stdout' in data && 'stderr' in data) {
    const lines = ['exitCode' in data && `退出码 ${data.exitCode}`, data.stdout,
      data.stderr && `标准错误\n${data.stderr}`,
      'stdoutTruncated' in data && data.stdoutTruncated && '标准输出已截断。',
      'stderrTruncated' in data && data.stderrTruncated && '标准错误已截断。']
    return lines.filter(Boolean).join('\n')
  }
  return JSON.stringify(data, null, 2)
}
</script>

<template>
  <AssistantQuestionForm v-if="question && !plan" :question="question" :busy="busy"
    @submit="emit('submit', $event)" @cancel="emit('cancel')" />
  <AssistantActionForm
    v-else-if="plan?.kind === 'form' && plan.fields.length" :key="revision" :plan="plan" :busy="!!busy" :error="error"
    @submit="emit('submit', $event)" @cancel="emit('cancel')"
  />
  <Collapsible v-else-if="plan?.kind === 'result'" class="flex min-w-0 flex-col" :aria-busy="!!busy">
    <CollapsibleTrigger
      class="group flex max-w-full min-h-7 min-w-0 items-center gap-2 self-start py-1 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <component :is="statuses[plan.output.status].icon" class="size-4 shrink-0" :class="{ 'text-destructive': plan.output.status === 'error' }" aria-hidden="true" />
      <span class="shrink-0" :class="{ 'text-destructive': plan.output.status === 'error' }">{{ statuses[plan.output.status].label }}</span>
      <template v-if="local">
        <span class="shrink-0">{{ operationTitle(local.input) }}</span>
        <span class="truncate font-mono text-xs">{{ operationTarget(local.input) }}</span>
      </template>
      <span v-else class="truncate">{{ plan.output.message }}</span>
      <ChevronRightIcon class="size-3.5 shrink-0 group-data-[state=open]:rotate-90" aria-hidden="true" />
    </CollapsibleTrigger>
    <CollapsibleContent class="my-1 ms-2 flex min-w-0 flex-col gap-2 border-s ps-4 text-sm select-text">
      <p class="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{{ plan.output.message }}</p>
      <p v-if="plan.output.approval" class="break-words text-muted-foreground">
        {{ approvalLabel(plan.output.approval) }}<template v-if="plan.output.approval.reason !== plan.output.message"> · {{ plan.output.approval.reason }}</template>
      </p>
      <p v-if="plan.details" class="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{{ plan.details }}</p>
      <AssistantLocalDetails v-if="local" :input="local.input" />
      <pre v-if="plan.output.data != null && (local || !plan.details)" class="max-h-80 overflow-auto bg-muted p-2 text-xs whitespace-pre-wrap break-all">{{ local ? localResult(plan.output.data) : JSON.stringify(plan.output.data, null, 2) }}</pre>
    </CollapsibleContent>
  </Collapsible>
  <p v-else class="flex min-h-7 items-center gap-2 py-1 text-sm text-muted-foreground" role="status">
    <LoaderCircleIcon v-if="busy" class="size-4 animate-spin" aria-hidden="true" />
    {{ busy ? '正在处理操作…' : '等待审批' }}
  </p>
</template>
