<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { useRoute, useRouter } from 'vue-router'
import { formatBytes, formatUptime, proxyLabels } from '@multi-awe/shared'
import { FolderOpenIcon, PencilIcon, LinkIcon, TrashIcon, DownloadIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Field, FieldLabel, FieldGroup } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import ProfileEditor from '@/components/ProfileEditor.vue'
import LoginMigrationDialog from '@/components/LoginMigrationDialog.vue'
import InstanceActions from '@/components/InstanceActions.vue'
import ProcessTable from '@/components/ProcessTable.vue'
import IoSamplingStatus from '@/components/IoSamplingStatus.vue'
import { useManagerStore } from '@/stores/manager'
import { native, NativeError } from '@/services/native'
import { visibleProcessRows } from '@/lib/processes'

const manager = useManagerStore()
const route = useRoute()
const router = useRouter()
const profile = computed(() => manager.profiles.find((p) => p.id === route.params.id))
const runtime = computed(() => (profile.value ? manager.runtime(profile.value.id) : undefined))
const processes = computed(
  () => manager.snapshot?.processes.filter((p) => p.profileId === profile.value?.id) ?? [],
)
const visibleProcessCount = computed(() => visibleProcessRows(processes.value).length)
const metrics = computed(() => manager.metrics(profile.value?.id))
const logs = computed(() => manager.logs.filter((log) => log.profileId === profile.value?.id))
const editing = ref(false)
const exportingLogin = ref(false)
const removing = ref(false)
const shortcut = ref(false)
const shortcutName = ref('')
const shortcutExists = ref(false)
const shortcutBusy = ref(false)
const proxyPending = computed(
  () =>
    profile.value &&
    runtime.value?.appliedProxy &&
    JSON.stringify(profile.value.proxy) !== JSON.stringify(runtime.value.appliedProxy),
)
const removable = computed(
  () => ['stopped', 'error'].includes(runtime.value?.state ?? '') && !manager.monitorError,
)
watch([
  () => profile.value?.id,
  () => runtime.value?.error,
  () => runtime.value?.appearanceError,
  () => runtime.value?.appearanceOwned,
], ([id, error, appearanceError, appearanceOwned], _, onCleanup) => {
  if (!id || (!error && !appearanceError)) return
  const toastId = `instance-error-${id}`
  toast.error(appearanceError ? '窗口外观异常' : '实例需要处理', {
    id: toastId,
    description: [error, appearanceError].filter(Boolean).join('；'),
    duration: Infinity,
    ...(appearanceError && appearanceOwned ? {
      action: { label: '重新应用外观', onClick: () => { void manager.action(String(id), 'applyAppearance') } },
    } : {}),
  })
  onCleanup(() => toast.dismiss(toastId))
}, { immediate: true })
watch([
  () => profile.value?.id,
  () => runtime.value?.state === 'running' && profile.value?.source === 'imported' && !runtime.value?.appearanceOwned,
], ([id, external], _, onCleanup) => {
  if (!id || !external) return
  const toastId = `external-instance-${id}`
  toast.info('外部启动的实例', {
    id: toastId,
    description: '当前只观察与控制。下次通过 MultiAWE 启动时接管窗口外观。',
    duration: 8000,
  })
  onCleanup(() => toast.dismiss(toastId))
}, { immediate: true })
function openShortcut() {
  shortcutName.value = profile.value?.name ?? ''
  shortcutExists.value = false
  shortcut.value = true
}
async function createShortcut(replace = false) {
  shortcutBusy.value = true
  try {
    const result = await native<{ message: string }>({
      action: 'shortcut',
      id: profile.value!.id,
      name: shortcutName.value,
      replace,
    })
    manager.notice = result.message
    shortcut.value = false
    await manager.refreshLogs()
  } catch (reason) {
    shortcutExists.value = reason instanceof NativeError && reason.code === 'SHORTCUT_EXISTS'
    toast.error(shortcutExists.value ? '快捷方式已存在' : '快捷方式创建失败', {
      description: reason instanceof Error ? reason.message : String(reason),
    })
  } finally {
    shortcutBusy.value = false
  }
}
async function remove() {
  removing.value = false
  if (profile.value && (await manager.remove(profile.value.id))) await router.push('/instances')
}
</script>

<template>
  <section v-if="profile" aria-label="实例详情" class="flex min-w-0 flex-col gap-3">
    <Teleport to="#page-actions">
      <InstanceActions :profile="profile" expanded />
    </Teleport>
    <section aria-labelledby="profile-config-heading" class="min-w-0 border">
      <header class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
        <h2 id="profile-config-heading" class="text-sm font-medium">实例配置</h2>
        <dl aria-label="运行时长" class="ml-auto flex min-w-0 items-center gap-2 text-xs tabular-nums">
          <dt class="shrink-0 text-muted-foreground">已运行</dt>
          <dd class="min-w-0 truncate" :title="formatUptime(runtime?.startedAt, manager.snapshot?.sampledAt)">{{ formatUptime(runtime?.startedAt, manager.snapshot?.sampledAt) }}</dd>
        </dl>
      </header>
      <div class="flex flex-col gap-3 p-3">
        <dl class="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt v-if="profile.note" class="text-muted-foreground">备注</dt>
          <dd v-if="profile.note" class="break-all">{{ profile.note }}</dd>
          <dt class="text-muted-foreground">资料位置</dt>
          <dd class="break-all">
            {{ profile.source === 'default' ? `由系统默认 ${profile.app === 'opencode' ? 'OpenCode' : 'ChatGPT'} 管理` : profile.root }}
          </dd>
          <dt class="text-muted-foreground">代理配置</dt>
          <dd>
            {{ profile.source === 'default' ? '应用自行管理' : proxyLabels[profile.proxy.mode]
            }}{{ profile.proxy.mode === 'manual' ? ` · ${profile.proxy.url}` : '' }}
            <Badge v-if="proxyPending" variant="outline" class="ml-2">等待重启</Badge>
          </dd>
          <dt class="text-muted-foreground">本次启动代理</dt>
          <dd>
            {{ runtime?.appliedProxy ? runtime.proxy || '直连' : '未由管理器启动，尚未确认' }}
          </dd>
          <dt class="text-muted-foreground">启动时间</dt>
          <dd>
            {{ runtime?.startedAt ? new Date(runtime.startedAt).toLocaleString() : '—' }}
          </dd>
          <dt class="text-muted-foreground">实例 ID</dt>
          <dd class="break-all text-xs">{{ profile.id }}</dd>
        </dl>
        <div class="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" @click="editing = true">
            <PencilIcon data-icon="inline-start" />
            编辑配置
          </Button>
          <Button
            v-if="profile.source !== 'default'"
            variant="outline"
            size="sm"
            @click="manager.openFolder('profile', profile.id)"
          >
            <FolderOpenIcon data-icon="inline-start" />
            打开资料
          </Button>
          <Button variant="outline" size="sm" @click="openShortcut">
            <LinkIcon data-icon="inline-start" />
            桌面快捷方式
          </Button>
          <Button v-if="profile.app === 'chatgpt' && profile.source !== 'default'" variant="outline" size="sm" @click="exportingLogin = true">
            <DownloadIcon data-icon="inline-start" />导出登录状态
          </Button>
          <Button
            variant="ghost"
            size="sm"
            :disabled="!removable || manager.busy[profile.id]"
            @click="removing = true"
          >
            <TrashIcon data-icon="inline-start" />
            移除管理记录
          </Button>
        </div>
        <p class="text-xs text-muted-foreground">
          移除仅取消管理，保留资料。运行中的实例需要先停止。
        </p>
      </div>
    </section>
    <section aria-labelledby="profile-processes-heading" class="w-full min-w-0 border">
      <header class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-y-2 border-b px-3 py-2">
        <h2
          id="profile-processes-heading"
          class="flex min-w-0 items-center gap-2 text-sm font-medium"
          title="仅显示主进程和直属子进程；资源汇总包含全部应用进程。"
        >
          进程
          <Badge variant="secondary" class="tabular-nums" :aria-label="`${visibleProcessCount} 个进程`">
            {{ visibleProcessCount }}
          </Badge>
        </h2>
        <div class="flex min-w-0 flex-col gap-2">
          <dl aria-label="资源状态" class="grid min-w-0 grid-cols-3 items-start text-right text-xs tabular-nums">
            <div class="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <dt class="text-muted-foreground">CPU</dt>
              <dd class="min-w-[7ch]">{{ metrics.cpu == null ? '—' : metrics.cpu.toFixed(1) + '%' }}</dd>
            </div>
            <div class="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <dt class="text-muted-foreground" title="应用进程工作集相加估算值">内存</dt>
              <dd class="min-w-[9ch]">{{ formatBytes(metrics.memory) }}</dd>
            </div>
            <div class="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
              <dt class="text-muted-foreground">应用进程</dt>
              <dd class="min-w-[4ch]">{{ metrics.count }}</dd>
            </div>
          </dl>
          <IoSamplingStatus class="self-end" />
        </div>
      </header>
      <ProcessTable :processes="processes" :sampling="manager.snapshot?.ioSampling" />
    </section>
    <section aria-labelledby="profile-logs-heading" class="min-w-0 border">
      <header class="border-b px-3 py-2">
        <h2 id="profile-logs-heading" class="text-sm font-medium">最近操作</h2>
      </header>
      <div class="p-3">
        <ol v-if="logs.length" class="flex flex-col gap-2">
          <li
            v-for="(log, index) in logs.slice(0, 15)"
            :key="index"
            class="flex flex-wrap gap-x-4 gap-y-1 text-sm"
          >
            <time class="text-muted-foreground">{{ new Date(log.time).toLocaleString() }}</time>
            <span>{{ log.message }}</span>
          </li>
        </ol>
        <p v-else class="text-sm text-muted-foreground">暂无操作记录</p>
      </div>
    </section>
    <ProfileEditor v-if="editing" :key="profile.id" :profile="profile" @close="editing = false" />
    <LoginMigrationDialog v-if="exportingLogin" :key="profile.id" :profile="profile" @close="exportingLogin = false" />
    <AlertDialog :open="removing" @update:open="(value) => (removing = value)">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>移除 {{ profile.name }} 的管理记录？</AlertDialogTitle>
          <AlertDialogDescription>
            资料文件与登录资料将保留。已有快捷方式会提示实例不存在。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="remove">移除记录</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog :open="shortcut" @update:open="(value) => (shortcut = value)">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>创建桌面快捷方式</DialogTitle>
          <DialogDescription>双击打开对应实例，已运行时定位窗口。</DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel for="shortcut-name">快捷方式名称</FieldLabel>
            <Input
              id="shortcut-name"
              v-model="shortcutName"
              :maxlength="80"
              @update:model-value="shortcutExists = false"
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" @click="shortcut = false">取消</Button>
          <Button
            :disabled="shortcutBusy"
            :variant="shortcutExists ? 'destructive' : 'default'"
            @click="createShortcut(shortcutExists)"
          >
            {{
              shortcutBusy ? '创建中…' : shortcutExists ? '确认替换同名快捷方式' : '创建快捷方式'
            }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
  <Empty v-else class="border">
    <EmptyHeader>
      <EmptyTitle>实例不存在</EmptyTitle>
      <EmptyDescription>它可能已经被移除，请返回实例列表。</EmptyDescription>
    </EmptyHeader>
    <Button as-child><RouterLink to="/instances">返回实例</RouterLink></Button>
  </Empty>
</template>
