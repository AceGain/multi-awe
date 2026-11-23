<script setup lang="ts">
import { CheckIcon, CircleAlertIcon, ClockIcon, LoaderCircleIcon, XIcon } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { AssistantPlan, AssistantValue } from '@/services/assistant-actions'
import AssistantActionForm from './AssistantActionForm.vue'

defineProps<{
  plan?: AssistantPlan
  busy?: boolean
  revision?: number
  error?: string
}>()
const emit = defineEmits<{ submit: [values: Record<string, AssistantValue>]; cancel: [] }>()
const statuses = {
  ok: { label: '已完成', icon: CheckIcon },
  pending: { label: '等待状态确认', icon: ClockIcon },
  error: { label: '操作失败', icon: CircleAlertIcon },
  cancelled: { label: '已取消', icon: XIcon },
}
</script>

<template>
  <AssistantActionForm
    v-if="plan?.kind === 'form'" :key="revision" :plan="plan" :busy="!!busy" :error="error"
    @submit="emit('submit', $event)" @cancel="emit('cancel')"
  />
  <Card v-else-if="plan?.kind === 'result'" size="sm" class="w-full max-w-xl" :aria-busy="!!busy">
    <CardHeader>
      <CardTitle class="flex items-start justify-between gap-3">
        <span class="min-w-0 break-words">{{ plan.output.message }}</span>
        <Badge :variant="plan.output.status === 'error' ? 'destructive' : 'secondary'" class="shrink-0" role="status">
          <component :is="statuses[plan.output.status].icon" data-icon="inline-start" />
          {{ statuses[plan.output.status].label }}
        </Badge>
      </CardTitle>
    </CardHeader>
    <CardContent v-if="plan.details || plan.output.approval?.approved" class="flex flex-col gap-2">
      <p v-if="plan.output.approval?.approved" class="break-words text-sm text-muted-foreground">
        AI 已批准 · {{ plan.output.approval.reason }}
      </p>
      <details v-if="plan.details">
        <summary class="cursor-pointer text-sm text-muted-foreground">查看详细结果</summary>
        <p class="mt-2 max-h-60 overflow-y-auto break-words whitespace-pre-wrap text-sm">{{ plan.details }}</p>
      </details>
    </CardContent>
  </Card>
  <p v-else class="flex items-center gap-2 py-1 text-sm text-muted-foreground" role="status">
    <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" />
    正在准备操作…
  </p>
</template>
