<script setup lang="ts">
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, ClockIcon, LoaderCircleIcon, XIcon } from '@lucide/vue'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import type { AssistantPlan, AssistantToolOutput, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import AssistantActionForm from './AssistantActionForm.vue'
import AssistantLocalDetails from './AssistantLocalDetails.vue'

defineProps<{
  plan?: AssistantPlan
  busy?: boolean
  revision?: number
  error?: string
  local?: LocalRequest
}>()
const emit = defineEmits<{ submit: [values: Record<string, AssistantValue>]; cancel: [] }>()
const statuses = {
  ok: { label: '已完成', icon: CheckIcon },
  pending: { label: '等待状态确认', icon: ClockIcon },
  error: { label: '操作失败', icon: CircleAlertIcon },
  cancelled: { label: '已取消', icon: XIcon },
}
const localTitles = { readFile: '读取文件', writeFile: '写入文件', runCommand: '执行命令' }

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
  <Card v-if="local && !plan" size="sm" class="w-full max-w-xl" :aria-busy="busy">
    <CardHeader><CardTitle>{{ localTitles[local.input.action] }}</CardTitle></CardHeader>
    <CardContent class="flex min-w-0 flex-col gap-3">
      <AssistantLocalDetails :input="local.input" />
      <p v-if="local.input.action === 'readFile'" class="text-sm text-muted-foreground">文件内容将作为工具结果提供给当前模型。</p>
      <p v-if="local.input.action === 'writeFile'" class="text-sm text-muted-foreground">如果目标文件已存在，其内容将被覆盖。</p>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    </CardContent>
    <CardFooter class="justify-end gap-2">
      <Button v-if="!local.decision" type="button" variant="outline" size="sm" :disabled="busy" @click="emit('cancel')">拒绝</Button>
      <Button type="button" size="sm" :disabled="busy" @click="emit('submit', {})">
        <LoaderCircleIcon v-if="busy" data-icon="inline-start" class="animate-spin" />
        {{ busy ? '正在处理…' : local.decision ? '核对执行结果' : '批准本次操作' }}
      </Button>
    </CardFooter>
  </Card>
  <AssistantActionForm
    v-else-if="plan?.kind === 'form'" :key="revision" :plan="plan" :busy="!!busy" :error="error"
    @submit="emit('submit', $event)" @cancel="emit('cancel')"
  />
  <Collapsible v-else-if="plan?.kind === 'result'" class="min-w-0" :aria-busy="!!busy">
    <CollapsibleTrigger
      class="group inline-flex max-w-full min-w-0 items-center gap-2 py-1 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <component :is="statuses[plan.output.status].icon" class="size-4 shrink-0" :class="{ 'text-destructive': plan.output.status === 'error' }" aria-hidden="true" />
      <span class="shrink-0" :class="{ 'text-destructive': plan.output.status === 'error' }">{{ statuses[plan.output.status].label }}</span>
      <template v-if="local">
        <span class="shrink-0">{{ local.input.action === 'runCommand' ? (local.input.shell === 'cmd' ? 'CMD' : 'PowerShell') : localTitles[local.input.action] }}</span>
        <span class="truncate font-mono text-xs">{{ local.input.action === 'runCommand' ? local.input.command : local.input.path }}</span>
      </template>
      <span v-else class="truncate">{{ plan.output.message }}</span>
      <ChevronRightIcon class="size-3.5 shrink-0 group-data-[state=open]:rotate-90" aria-hidden="true" />
    </CollapsibleTrigger>
    <CollapsibleContent class="mt-1 mb-2 ml-2 flex min-w-0 flex-col gap-3 border-l pl-4 text-sm select-text">
      <p class="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{{ plan.output.message }}</p>
      <p v-if="plan.output.approval" class="break-words text-muted-foreground">
        {{ plan.output.approval.approved ? 'AI 已批准' : 'AI 拒绝' }} · {{ plan.output.approval.reason }}
      </p>
      <p v-if="plan.details" class="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{{ plan.details }}</p>
      <AssistantLocalDetails v-if="local" :input="local.input" />
      <pre v-if="plan.output.data != null && (local || !plan.details)" class="max-h-80 overflow-auto bg-muted p-2 text-xs whitespace-pre-wrap break-all">{{ local ? localResult(plan.output.data) : JSON.stringify(plan.output.data, null, 2) }}</pre>
    </CollapsibleContent>
  </Collapsible>
  <p v-else class="flex items-center gap-2 py-1 text-sm text-muted-foreground" role="status">
    <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" />
    正在准备操作…
  </p>
</template>
