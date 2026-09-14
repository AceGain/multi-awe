import { useEffect, useRef, useState } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Download, FolderOpen, Link, Pencil, RefreshCw, ShieldCheck, Trash } from 'lucide-react'
import {
  appLabels, formatBytes, formatUptime, proxyLabels,
  type IoSampling, type LogEntry, type ProcessInfo, type Profile, type ProfileRuntime,
} from '@multi-awe/shared'
import InstanceProcessTable, { samplingHint } from '@/components/InstanceProcessTable'
import InstanceExportDialog, { type ExportScope } from '@/components/InstanceExportDialog'
import { notify } from '@/services/notifications'

export type DetailProps = {
  profile?: Profile
  runtime?: ProfileRuntime
  sampledAt?: string
  metrics: { cpu: number | null; memory: number | null; count: number }
  sampling?: IoSampling
  processes: ProcessInfo[]
  logs: LogEntry[]
  canRemove: boolean
  openEditor: () => void
  onExported: (scope: ExportScope) => void
  openFolder: (id: string) => void
  createShortcut: (id: string, name: string, replace: boolean) => Promise<{ kind: 'created' } | { kind: 'exists' | 'error'; message: string }>
  remove: (id: string) => Promise<void>
  retrySampling: () => Promise<void>
}

function ShortcutDialog({ profile, createShortcut, close, busy, onBusyChange }: {
  profile: Profile
  createShortcut: DetailProps['createShortcut']
  close: () => void
  busy: boolean
  onBusyChange: (value: boolean) => void
}) {
  const [name, setName] = useState(profile.name)
  const [failure, setFailure] = useState<{ name: string; exists: boolean; message: string }>()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const feedback = failure?.name === name ? failure : undefined
  const replace = feedback?.exists ?? false
  async function submit() {
    if (busy) return
    onBusyChange(true)
    try {
      const outcome = await createShortcut(profile.id, name, replace)
      if (!active.current) {
        if (outcome.kind !== 'created') notify.error(outcome.kind === 'exists' ? '快捷方式已存在' : '快捷方式创建失败', { description: outcome.message })
        return
      }
      if (outcome.kind === 'created') close()
      else setFailure({ name, exists: outcome.kind === 'exists', message: outcome.message })
    } finally {
      onBusyChange(false)
    }
  }
  function changeOpen(open: boolean) { if (!open) close() }
  return (
    <Dialog isOpen onOpenChange={changeOpen} width={480} aria-describedby="shortcut-description">
      <DialogHeader title="创建桌面快捷方式" onOpenChange={changeOpen} />
      <div className="flex flex-col gap-4 py-3">
        <p id="shortcut-description">双击打开对应实例，已运行时定位窗口。</p>
        <TextInput id="shortcut-name" label="快捷方式名称" value={name} aria-invalid={!!feedback}
          aria-describedby={feedback ? 'shortcut-error' : undefined}
          ref={input => { if (input) input.maxLength = 80 }}
          onChange={value => { setName(value); setFailure(undefined) }} />
        {feedback && <p role="alert" id="shortcut-error" aria-label="快捷方式错误" className="text-(--color-text-error)">
          {feedback.exists ? '快捷方式已存在' : '快捷方式创建失败'}：{feedback.message}
        </p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button label="取消" onClick={close} />
          <Button label={busy ? '创建中…' : replace ? '确认替换同名快捷方式' : '创建快捷方式'}
            isDisabled={busy} variant={replace ? 'destructive' : 'primary'} onClick={submit} />
        </div>
      </div>
    </Dialog>
  )
}

function SamplingStatus({ sampling, retry }: { sampling?: IoSampling; retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  if (!sampling || sampling.state === 'ready') return null
  const needsPermission = sampling.state === 'permissionRequired'
  async function requestSampling() {
    if (busy) return
    setBusy(true)
    try { await retry() } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-1 text-xs" role="status">
      <span>{needsPermission ? '采样需权限' : sampling.state === 'error' ? '采样不可用' : '采样中'}</span>
      <IconButton label="磁盘和网络采样说明" size="sm" variant="ghost" icon={<Icon icon="info" />} tooltip={samplingHint(sampling)} />
      {sampling.state !== 'starting' && (
        <Button size="sm" label={busy ? '请稍候…' : needsPermission ? '授权采样' : '重试采样'}
          icon={needsPermission ? <ShieldCheck size={16} /> : <RefreshCw size={16} />}
          aria-label={needsPermission ? '授权磁盘和网络采样' : '重试磁盘和网络采样'} isDisabled={busy} onClick={requestSampling} />
      )}
    </div>
  )
}

export default function InstanceDetailPage(props: DetailProps) {
  const [dialog, setDialog] = useState<'shortcut' | 'remove' | 'export' | null>(null)
  const [shortcutBusy, setShortcutBusy] = useState(false)
  const { profile, runtime, sampledAt, metrics, sampling, processes, logs } = props
  if (!profile) return (
    <EmptyState title="实例不存在" description="它可能已经被移除，请返回实例列表。"
      actions={<Button href="#/instances" variant="primary" label="返回实例" />} />
  )
  const uptime = formatUptime(runtime?.startedAt, sampledAt)
  const appliedProxy = runtime?.appliedProxy
  const proxyPending = appliedProxy && (appliedProxy.mode !== profile.proxy.mode || appliedProxy.url !== profile.proxy.url)
  return (
    <section aria-label="实例详情" className="flex min-w-0 flex-col gap-3 text-sm">
      <section aria-labelledby="profile-config-heading" className="min-w-0 rounded-md border">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
          <h2 id="profile-config-heading" className="font-medium">实例配置</h2>
          <dl aria-label="运行时长" className="ml-auto flex min-w-0 items-center gap-2 text-xs tabular-nums">
            <dt>已运行</dt><dd title={uptime} className="truncate">{uptime}</dd>
          </dl>
        </header>
        <div className="flex flex-col gap-3 p-3">
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 [&>dt]:text-(--color-text-secondary)">
            <dt>应用类型</dt><dd>{appLabels[profile.app]}</dd>
            {profile.note && <><dt>备注</dt><dd className="break-all select-text">{profile.note}</dd></>}
            <dt>资料位置</dt><dd className={profile.source === 'default' ? '' : 'break-all select-text'}>{profile.source === 'default' ? '由系统默认 ' + appLabels[profile.app] + ' 管理' : profile.root}</dd>
            <dt>代理配置</dt><dd>
              {profile.source === 'default' ? '应用自行管理' : proxyLabels[profile.proxy.mode]}
              {profile.proxy.mode === 'manual' && <span className="break-all select-text"> · {profile.proxy.url}</span>}
              {proxyPending && <Badge className="ml-2" label="等待重启" />}
            </dd>
            <dt>本次启动代理</dt><dd className={runtime?.proxy ? 'break-all select-text' : ''}>{appliedProxy ? runtime?.proxy || '直连' : '未由管理器启动，尚未确认'}</dd>
            <dt>启动时间</dt><dd>{runtime?.startedAt ? new Date(runtime.startedAt).toLocaleString() : '—'}</dd>
            <dt>实例 ID</dt><dd className="break-all text-xs select-text">{profile.id}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" label="编辑配置" icon={<Pencil size={16} />} onClick={props.openEditor} />
            <Button size="sm" label="打开资料" icon={<FolderOpen size={16} />} onClick={() => props.openFolder(profile.id)} />
            <Button size="sm" label="桌面快捷方式" icon={<Link size={16} />} onClick={() => setDialog('shortcut')} />
            {profile.app === 'chatgpt' && <Button size="sm" label="导出实例" icon={<Download size={16} />} onClick={() => setDialog('export')} />}
            <Button size="sm" variant="ghost" label="移除管理记录" icon={<Trash size={16} />} isDisabled={!props.canRemove} onClick={() => setDialog('remove')} />
          </div>
          <p className="text-xs text-(--color-text-secondary)">移除仅取消管理，保留资料。运行中的实例需要先停止。</p>
        </div>
      </section>
      <section aria-labelledby="profile-processes-heading" className="w-full min-w-0 overflow-hidden rounded-md border">
        <header className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-y-2 border-b px-3 py-2">
          <h2 id="profile-processes-heading" className="font-medium" title="展示全部应用进程，可展开或折叠子进程；资源汇总包含全部应用进程。">进程</h2>
          <div className="flex min-w-0 flex-col gap-2">
            <dl aria-label="资源状态" className="grid min-w-0 grid-cols-3 text-right text-xs tabular-nums">
              <div className="flex flex-wrap justify-end gap-x-2"><dt>CPU</dt><dd className="min-w-[7ch]">{metrics.cpu == null ? '—' : metrics.cpu.toFixed(1) + '%'}</dd></div>
              <div className="flex flex-wrap justify-end gap-x-2"><dt title="应用进程工作集相加估算值">内存</dt><dd className="min-w-[9ch]">{formatBytes(metrics.memory)}</dd></div>
              <div className="flex flex-wrap justify-end gap-x-2"><dt>应用进程</dt><dd className="min-w-[4ch]">{metrics.count}</dd></div>
            </dl>
            <SamplingStatus sampling={sampling} retry={props.retrySampling} />
          </div>
        </header>
        <InstanceProcessTable processes={processes} sampling={sampling} />
      </section>
      <section aria-labelledby="profile-logs-heading" className="min-w-0 rounded-md border">
        <header className="border-b px-3 py-2"><h2 id="profile-logs-heading" className="font-medium">最近操作</h2></header>
        <div className="p-3">
          {logs.length ? (
            <ol className="flex flex-col gap-2">
              {logs.map((log, index) => <li key={index} className="flex flex-wrap gap-x-4 gap-y-1">
                <time className="text-(--color-text-secondary)" dateTime={log.time}>{new Date(log.time).toLocaleString()}</time>
                <span className="select-text">{log.message}</span>
              </li>)}
            </ol>
          ) : <p className="text-(--color-text-secondary)">暂无操作记录</p>}
        </div>
      </section>
      {dialog === 'shortcut' && <ShortcutDialog profile={profile} createShortcut={props.createShortcut}
        busy={shortcutBusy} onBusyChange={setShortcutBusy} close={() => setDialog(null)} />}
      {dialog === 'export' && <InstanceExportDialog profile={profile} onExported={props.onExported} close={() => setDialog(null)} />}
      <AlertDialog isOpen={dialog === 'remove'} onOpenChange={open => { if (!open) setDialog(null) }}
        title={'移除 ' + profile.name + ' 的管理记录？'} description="资料文件与登录资料将保留。已有快捷方式会提示实例不存在。"
        cancelLabel="取消" actionLabel="移除记录" onAction={() => { setDialog(null); if (props.canRemove) void props.remove(profile.id) }} />
    </section>
  )
}
