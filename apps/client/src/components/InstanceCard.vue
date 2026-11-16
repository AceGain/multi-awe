<script setup lang="ts">
import { computed } from 'vue'
import { GripVerticalIcon } from '@lucide/vue'
import { formatBytes, proxyLabels, type Profile } from '@multi-awe/shared'
import InstanceActions from '@/components/InstanceActions.vue'
import InstanceStatus from '@/components/InstanceStatus.vue'
import ProfileIcon from '@/components/ProfileIcon.vue'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { useManagerStore } from '@/stores/manager'

const props = defineProps<{ profile: Profile; dragDisabled: boolean }>()
const emit = defineEmits<{ edit: []; reorderKey: [event: KeyboardEvent] }>()
const manager = useManagerStore()
const metrics = computed(() => manager.metrics(props.profile.id))
const sourceLabels: Record<Profile['source'], string> = {
  default: '系统默认实例',
  imported: '已有资料',
  managed: '独立资料',
}
const proxy = computed(() =>
  props.profile.source === 'default' ? '应用自行管理' : proxyLabels[props.profile.proxy.mode],
)
</script>

<template>
  <Card
    :data-profile-id="profile.id"
    role="listitem"
    size="sm"
    class="min-w-0 rounded-[14px] motion-safe:transition-shadow hover:shadow-sm"
  >
    <CardHeader class="flex min-w-0 items-start gap-3">
      <RouterLink
        :to="`/instances/${profile.id}`"
        class="group/link flex min-w-0 flex-1 items-center gap-3 rounded-sm focus-visible:outline-2"
      >
        <span class="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-muted">
          <ProfileIcon :app="profile.app" :color="profile.source === 'default' ? undefined : profile.color" />
        </span>
        <div class="min-w-0">
          <CardTitle class="truncate group-hover/link:underline" :title="profile.name">
            {{ profile.name }}
          </CardTitle>
          <CardDescription class="truncate text-xs" :title="profile.note || sourceLabels[profile.source]">
            {{ profile.note || sourceLabels[profile.source] }}
          </CardDescription>
        </div>
      </RouterLink>
      <div class="-mr-1 flex shrink-0 items-center gap-1">
        <InstanceStatus :profile-id="profile.id" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-drag-handle
          :aria-disabled="dragDisabled"
          :aria-label="`调整 ${profile.name} 的顺序`"
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          title="拖动排序，或按方向键调整顺序"
          class="touch-none cursor-grab active:cursor-grabbing aria-disabled:cursor-default aria-disabled:opacity-50"
          @keydown="emit('reorderKey', $event)"
        >
          <GripVerticalIcon />
        </Button>
      </div>
    </CardHeader>
    <CardContent>
      <dl class="grid grid-cols-[0.85fr_1fr_1.25fr] divide-x divide-border rounded-[10px] bg-muted/60 py-2.5">
        <div class="flex min-w-0 flex-col gap-1 px-3">
          <dt class="text-xs text-muted-foreground">CPU</dt>
          <dd class="truncate font-medium tabular-nums">
            {{ metrics.cpu == null ? '—' : metrics.cpu.toFixed(1) + '%' }}
          </dd>
        </div>
        <div class="flex min-w-0 flex-col gap-1 px-3">
          <dt class="text-xs text-muted-foreground">内存</dt>
          <dd class="truncate font-medium tabular-nums">{{ formatBytes(metrics.memory) }}</dd>
        </div>
        <div class="flex min-w-0 flex-col gap-1 px-3">
          <dt class="text-xs text-muted-foreground">代理</dt>
          <dd class="truncate font-medium" :title="proxy">{{ proxy }}</dd>
        </div>
      </dl>
    </CardContent>
    <CardFooter class="mt-auto">
      <InstanceActions :profile="profile" editable details @edit="emit('edit')" />
    </CardFooter>
  </Card>
</template>
