<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { BoxesIcon, FolderInputIcon, PlusIcon, RefreshCwIcon, UploadIcon } from '@lucide/vue'
import { formatBytes, proxyLabels, type Profile, type ProfileInput } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { desktop } from '@/services/native'
import { Button } from '@/components/ui/button'
import InstanceStatus from '@/components/InstanceStatus.vue'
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
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@/components/ui/table'
import ProfileIcon from '@/components/ProfileIcon.vue'
import ProfileEditor from '@/components/ProfileEditor.vue'
import LoginMigrationDialog from '@/components/LoginMigrationDialog.vue'
import InstanceActions from '@/components/InstanceActions.vue'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
const manager = useManagerStore()
const router = useRouter()
const isDesktop = desktop
const importing = ref(false)
const importingLogin = ref(false)
const editor = ref<{
  profile?: Profile
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}>()
const sorted = computed(() =>
  [...manager.profiles].sort(
    (a, b) =>
      Number(manager.runtime(b.id)?.state === 'running') -
      Number(manager.runtime(a.id)?.state === 'running'),
  ),
)
const available = computed(() =>
  manager.candidates.filter(
    (c) => !manager.profiles.some((p) => p.root.toLowerCase() === c.root.toLowerCase()),
  ),
)
watch([() => manager.loading, () => manager.installation, () => manager.opencodeInstallation], ([loading, installation, opencode]) => {
  if (isDesktop && !loading && !installation && !opencode) {
    toast.warning('未检测到支持的桌面应用', {
      id: 'installation-missing',
      description: '请在设置的“本机环境”中重新检测。',
      duration: 8000,
      action: { label: '打开设置', onClick: () => { void router.push('/settings') } },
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
            aria-label="添加实例"
            :disabled="!isDesktop || !manager.config"
            @click="editor = { source: 'managed' }"
          >
            <PlusIcon data-icon="inline-start" />
            <span class="action-label">添加实例</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>添加实例</TooltipContent>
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
      <Tooltip>
        <TooltipTrigger as-child>
          <Button size="sm" variant="outline" class="workspace-action" aria-label="导入登录状态" :disabled="!isDesktop || !manager.config" @click="importingLogin = true">
            <UploadIcon data-icon="inline-start" /><span class="action-label">导入登录状态</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>导入登录状态</TooltipContent>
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
    <div v-else class="instance-table-frame w-full min-w-0 overflow-hidden border">
      <Table class="table-auto">
        <TableHeader>
          <TableRow>
            <TableHead>名称</TableHead>
            <TableHead>状态</TableHead>
            <TableHead class="min-w-20 text-left">CPU</TableHead>
            <TableHead class="min-w-24 text-left">内存</TableHead>
            <TableHead class="pl-6">代理</TableHead>
            <TableHead>操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="profile in sorted" :key="profile.id">
            <TableCell>
              <RouterLink :to="`/instances/${profile.id}`" class="flex min-w-0 items-center gap-3">
                <ProfileIcon :app="profile.app" :color="profile.source === 'default' ? undefined : profile.color" />
                <div class="min-w-0">
                  <p class="truncate font-medium" :title="profile.name">{{ profile.name }}</p>
                  <p class="truncate text-xs text-muted-foreground" :title="profile.note">
                    {{
                      profile.note ||
                      (profile.source === 'default'
                        ? '系统默认实例'
                        : profile.source === 'imported'
                          ? '已有资料'
                          : '独立资料')
                    }}
                  </p>
                </div>
              </RouterLink>
            </TableCell>
            <TableCell>
              <InstanceStatus :profile-id="profile.id" />
            </TableCell>
            <TableCell class="text-left tabular-nums">
              <span class="inline-block min-w-[7ch]">
                {{
                  manager.metrics(profile.id).cpu == null
                    ? '—'
                    : manager.metrics(profile.id).cpu!.toFixed(1) + '%'
                }}
              </span>
            </TableCell>
            <TableCell class="text-left tabular-nums">
              <span class="inline-block min-w-[9ch]">{{ formatBytes(manager.metrics(profile.id).memory) }}</span>
            </TableCell>
            <TableCell class="pl-6" :title="profile.source === 'default' ? '应用自行管理' : proxyLabels[profile.proxy.mode]">
              {{ profile.source === 'default' ? '应用自行管理' : proxyLabels[profile.proxy.mode] }}
            </TableCell>
            <TableCell>
              <InstanceActions
                :profile="profile"
                responsive
                editable
                details
                @edit="editor = { profile }"
              />
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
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
    <ProfileEditor v-if="editor" v-bind="editor" @close="editor = undefined" />
    <LoginMigrationDialog v-if="importingLogin" @close="importingLogin = false" @imported="id => router.push(`/instances/${id}`)" />
  </section>
</template>
