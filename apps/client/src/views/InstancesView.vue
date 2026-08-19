<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { usePreferredReducedMotion } from '@vueuse/core'
import { useSortable } from '@vueuse/integrations/useSortable'
import { toast } from 'vue-sonner'
import { BoxesIcon, FolderInputIcon, PlusIcon, RefreshCwIcon } from '@lucide/vue'
import type { Profile, ProfileInput } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import InstanceCard from '@/components/InstanceCard.vue'
import ProfileEditor from '@/components/ProfileEditor.vue'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
const manager = useManagerStore()
const router = useRouter()
const settings = useSettingsDialogStore()
const isDesktop = desktop
const importing = ref(false)
const editor = ref<{
  profile?: Profile
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}>()
const dragDisabled = computed(() =>
  !isDesktop || manager.loading || Boolean(manager.busy.reorderProfiles) || manager.profiles.length < 2,
)
const instanceGrid = useTemplateRef<HTMLElement>('instanceGrid')
const cardOrder = computed({
  get: () => manager.profiles,
  set: (profiles: Profile[]) => {
    if (!dragDisabled.value) void manager.reorderProfiles(profiles.map(({ id }) => id))
  },
})
const reducedMotion = usePreferredReducedMotion()
useSortable(instanceGrid, cardOrder, {
  watchElement: true,
  draggable: '[data-profile-id]',
  handle: '[data-drag-handle]:not([aria-disabled="true"])',
  animation: reducedMotion.value === 'reduce' ? 0 : 150,
  ghostClass: 'opacity-40',
  forceFallback: true,
  fallbackOnBody: true,
  fallbackTolerance: 4,
})
async function moveInstance(id: string, event: KeyboardEvent) {
  if (dragDisabled.value || event.altKey || event.ctrlKey || event.metaKey) return
  const previous = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
  const following = event.key === 'ArrowDown' || event.key === 'ArrowRight'
  if (!previous && !following) return

  event.preventDefault()
  const ids = manager.profiles.map((profile) => profile.id)
  const from = ids.indexOf(id)
  const to = from + (previous ? -1 : 1)
  if (from < 0 || to < 0 || to >= ids.length) return

  ids.splice(from, 1)
  ids.splice(to, 0, id)
  const handle = event.currentTarget as HTMLButtonElement
  await manager.reorderProfiles(ids)
  await nextTick()
  if (document.activeElement === document.body) handle.focus()
}
const available = computed(() =>
  manager.candidates.filter(
    (c) => !manager.profiles.some((p) => p.root.toLowerCase() === c.root.toLowerCase()),
  ),
)
watch([() => manager.loading, () => manager.installation], ([loading, installation]) => {
  if (isDesktop && !loading && !installation) {
    toast.warning('未检测到 ChatGPT 桌面应用', {
      id: 'installation-missing',
      description: '请在设置的“本机环境”中重新检测。',
      duration: 8000,
      action: { label: '打开设置', onClick: () => settings.show('general') },
    })
  } else toast.dismiss('installation-missing')
}, { immediate: true })
onUnmounted(() => toast.dismiss('installation-missing'))
</script>

<template>
  <section aria-label="实例列表" class="flex min-w-0 flex-col gap-3">
    <Teleport to="#page-actions">
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            size="sm"
            class="workspace-action"
            variant="outline"
            aria-label="刷新"
            :disabled="!isDesktop || manager.loading"
            @click="manager.load()"
          >
            <RefreshCwIcon data-icon="inline-start" />
            <span class="action-label">刷新</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>刷新</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            size="sm"
            class="workspace-action"
            variant="outline"
            aria-label="新增"
            :disabled="!isDesktop || !manager.config"
            @click="editor = { source: 'managed' }"
          >
            <PlusIcon data-icon="inline-start" />
            <span class="action-label">新增</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>新增</TooltipContent>
      </Tooltip>
      <Tooltip v-if="available.length">
        <TooltipTrigger as-child>
          <Button size="sm" variant="outline" class="workspace-action" aria-label="接入已有资料" @click="importing = true">
            <FolderInputIcon data-icon="inline-start" />
            <span class="action-label">接入已有资料</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>接入已有资料</TooltipContent>
      </Tooltip>
    </Teleport>
    <Empty v-if="!manager.profiles.length" class="min-h-64 border">
      <EmptyHeader>
        <EmptyMedia variant="icon"><BoxesIcon /></EmptyMedia>
        <EmptyTitle>尚未配置实例</EmptyTitle>
        <EmptyDescription>
          {{ manager.loading ? '正在读取本地配置…' : '创建独立环境，或接入原版 A 与已有 B。' }}
        </EmptyDescription>
      </EmptyHeader>
      <div class="flex gap-2">
        <Button :disabled="!isDesktop || !manager.config" @click="editor = { source: 'managed' }">
          新建实例
        </Button>
        <Button
          variant="outline"
          :disabled="!isDesktop || !manager.config"
          @click="editor = { source: 'default' }"
        >
          接入默认 A
        </Button>
      </div>
    </Empty>
    <div
      v-else
      ref="instanceGrid"
      role="list"
      aria-label="实例"
      :aria-busy="manager.busy.reorderProfiles || undefined"
      class="grid min-w-0 grid-cols-1 gap-3 @min-[90rem]/workspace:grid-cols-2"
    >
      <InstanceCard
        v-for="profile in cardOrder"
        :key="profile.id"
        :profile="profile"
        :drag-disabled="dragDisabled"
        @edit="editor = { profile }"
        @reorder-key="moveInstance(profile.id, $event)"
      />
    </div>
    <AlertDialog v-model:open="importing">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>接入已有资料</AlertDialogTitle>
          <AlertDialogDescription>选择要接入的资料，确认配置后保存。已有资料会保留在原目录。</AlertDialogDescription>
        </AlertDialogHeader>
        <div class="flex max-h-64 flex-col gap-2 overflow-y-auto">
          <Button
            v-for="candidate in available"
            :key="candidate.root"
            variant="outline"
            :title="candidate.root"
            @click="
              importing = false;
              editor = { source: 'imported', initialRoot: candidate.root, initialName: candidate.name }
            "
          >接入 {{ candidate.name }}</Button>
        </div>
        <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <ProfileEditor
      v-if="editor"
      v-bind="editor"
      @close="editor = undefined"
      @imported="id => router.push(`/instances/${id}`)"
    />
  </section>
</template>
