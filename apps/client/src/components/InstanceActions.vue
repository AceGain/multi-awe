<script setup lang="ts">
import { computed, ref } from 'vue'
import { stateLabels, type Profile } from '@multi-awe/shared'
import {
  CrosshairIcon,
  InfoIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  PencilIcon,
  PlayIcon,
  RotateCwIcon,
  SquareIcon,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{
  profile: Profile
  expanded?: boolean
  responsive?: boolean
  details?: boolean
  editable?: boolean
}>()
const emit = defineEmits<{ edit: [] }>()
const manager = useManagerStore()
const state = computed(() => manager.runtime(props.profile.id)?.state ?? 'unknown')
const disabled = computed(() => manager.busy[props.profile.id] || !!manager.monitorError || !manager.snapshot)
const canStart = computed(() => state.value === 'stopped' || state.value === 'error')
const canStop = computed(() => ['running', 'unknown'].includes(state.value) && !!manager.runtime(props.profile.id))
const transitioning = computed(() => state.value === 'starting' || state.value === 'stopping')
const lifecycleLabel = computed(() =>
  canStart.value ? '启动' : canStop.value ? '停止' : stateLabels[state.value],
)
function toggleLifecycle() {
  if (canStart.value) void manager.action(props.profile.id, 'start')
  else if (canStop.value) confirmation.value = 'stop'
}
const confirmation = ref<'stop' | 'forceStop' | 'restart'>()
async function confirm() {
  const action = confirmation.value
  confirmation.value = undefined
  if (action) await manager.action(props.profile.id, action)
}
</script>

<template>
  <div :class="cn('flex items-center gap-2', details ? 'flex-nowrap' : 'flex-wrap', responsive && 'workspace-actions')">
    <Tooltip>
      <TooltipTrigger as-child>
        <Button
          size="sm"
          :variant="canStop || state === 'stopping' ? 'destructive' : 'outline'"
          :aria-label="lifecycleLabel"
          :disabled="disabled || (!canStart && !canStop)"
          :aria-busy="transitioning"
          @click="toggleLifecycle"
        >
          <LoaderCircleIcon v-if="transitioning" data-icon="inline-start" class="animate-spin" />
          <PlayIcon v-else-if="canStart" data-icon="inline-start" />
          <SquareIcon v-else data-icon="inline-start" />
          <span class="action-label">{{ lifecycleLabel }}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">{{ lifecycleLabel }}</TooltipContent>
    </Tooltip>
    <Tooltip v-if="manager.canFocus(profile.id)">
      <TooltipTrigger as-child>
        <Button
          size="sm"
          variant="outline"
          aria-label="定位"
          :disabled="disabled"
          @click="manager.action(profile.id, 'focus')"
        >
          <CrosshairIcon data-icon="inline-start" />
          <span class="action-label">定位</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">定位</TooltipContent>
    </Tooltip>
    <Tooltip v-if="editable">
      <TooltipTrigger as-child>
        <Button
          size="sm"
          variant="outline"
          aria-label="编辑"
          :disabled="manager.busy[profile.id] || manager.busy.saveProfile"
          @click="emit('edit')"
        >
          <PencilIcon data-icon="inline-start" />
          <span class="action-label">编辑</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">编辑</TooltipContent>
    </Tooltip>
    <Tooltip v-if="details">
      <TooltipTrigger as-child>
        <Button size="sm" variant="outline" as-child>
          <RouterLink :to="`/instances/${profile.id}`" aria-label="详情">
            <InfoIcon data-icon="inline-start" />
            <span class="action-label">详情</span>
          </RouterLink>
        </Button>
      </TooltipTrigger>
      <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">详情</TooltipContent>
    </Tooltip>
    <template v-if="expanded && !canStart">
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            size="sm"
            variant="outline"
            aria-label="重启"
            :disabled="disabled || state !== 'running'"
            @click="confirmation = 'restart'"
          >
            <RotateCwIcon data-icon="inline-start" />
            <span class="action-label">重启</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">重启</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            size="sm"
            variant="destructive"
            aria-label="强制结束"
            :disabled="disabled || state === 'starting'"
            @click="confirmation = 'forceStop'"
          >
            <OctagonXIcon data-icon="inline-start" />
            <span class="action-label">强制结束</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent v-if="responsive" data-action-tooltip class="pointer-events-none">强制结束</TooltipContent>
      </Tooltip>
    </template>
  </div>
  <AlertDialog
    :open="!!confirmation"
    @update:open="
      (value) => {
        if (!value) confirmation = undefined
      }
    "
  >
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {{ confirmation === 'forceStop' ? '强制结束' : confirmation === 'restart' ? '重启' : '停止' }}
          {{ profile.name }}？
        </AlertDialogTitle>
        <AlertDialogDescription>
          此操作可能中断这个实例正在进行的 Codex 任务。{{
            confirmation === 'forceStop'
              ? '将强制结束已确认属于该实例的应用进程。'
              : confirmation === 'stop'
                ? '先请求正常关闭窗口，仍在后台运行时会结束属于该实例的应用进程。'
                : '先请求关闭实例，确认退出后再启动。'
          }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <!-- confirm() captures the action before closing the controlled dialog. -->
        <Button
          type="button"
          :variant="confirmation === 'restart' ? 'default' : 'destructive'"
          @click="confirm"
        >
          确认{{ confirmation === 'forceStop' ? '结束' : confirmation === 'restart' ? '重启' : '停止' }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
