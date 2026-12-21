import { useEffect, useRef, useState } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge } from '@astryxdesign/core/Badge'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Download, EyeOff, FolderOpen, KeyRound, Link, Pencil, RefreshCw, ShieldCheck, Trash } from 'lucide-react'
import {
  appLabels, formatBytes, formatUptime,
  type IoSampling, type LogEntry, type ProcessInfo, type Profile, type ProfileRuntime,
} from '@multi-awe/shared'
import InstanceProcessTable, { samplingHint } from '@/components/InstanceProcessTable'
import InstanceExportDialog, { type ExportScope } from '@/components/InstanceExportDialog'
import InstanceLoginUpdateDialog from '@/components/InstanceLoginUpdateDialog'
import { notify } from '@/services/notifications'
import { usePreferencesStore } from '@/stores/preferences'
import { useTranslate } from '@/i18n'

export type DetailProps = {
  profile?: Profile
  runtime?: ProfileRuntime
  sampledAt?: string
  metrics: { cpu: number | null; memory: number | null; count: number }
  sampling?: IoSampling
  processes: ProcessInfo[]
  logs: LogEntry[]
  missing: boolean
  canRemove: boolean
  canUpdateLogin: boolean
  openEditor: () => void
  onExported: (scope: ExportScope, message?: string) => void
  onLoginUpdated: () => void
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
  const t = useTranslate()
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
        if (outcome.kind !== 'created') notify.error(outcome.kind === 'exists' ? t('instances.shortcutExists') : t('instances.shortcutFailed'), { description: outcome.message })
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
      <DialogHeader title={t('instances.createDesktopShortcut')} onOpenChange={changeOpen} />
      <div className="flex flex-col gap-4 py-3">
        <p id="shortcut-description">{t('instances.shortcutHelp')}</p>
        <TextInput id="shortcut-name" label={t('instances.shortcutName')} value={name} aria-invalid={!!feedback}
          aria-describedby={feedback ? 'shortcut-error' : undefined}
          ref={input => { if (input) input.maxLength = 80 }}
          onChange={value => { setName(value); setFailure(undefined) }} />
        {feedback && <p role="alert" id="shortcut-error" aria-label={t('instances.shortcutError')} className="text-(--color-text-error)">
          {feedback.exists ? t('instances.shortcutExists') : t('instances.shortcutFailed')}：{feedback.message}
        </p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button label={t('common.cancel')} onClick={close} />
          <Button label={busy ? t('instances.creating') : replace ? t('instances.replaceShortcut') : t('instances.createShortcut')}
            isDisabled={busy} variant={replace ? 'destructive' : 'primary'} onClick={submit} />
        </div>
      </div>
    </Dialog>
  )
}

function SamplingStatus({ sampling, retry }: { sampling?: IoSampling; retry: () => Promise<void> }) {
  const t = useTranslate()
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
      <span>{needsPermission ? t('process.samplingNeedsPermission') : sampling.state === 'error' ? t('process.samplingUnavailable') : t('process.sampling')}</span>
      <IconButton label={t('process.samplingHelp')} size="sm" variant="ghost" icon={<Icon icon="info" />} tooltip={samplingHint(t, sampling)} />
      {sampling.state !== 'starting' && (
        <Button size="sm" label={busy ? t('process.pleaseWait') : needsPermission ? t('process.authorize') : t('process.retrySampling')}
          icon={needsPermission ? <ShieldCheck size={16} /> : <RefreshCw size={16} />}
          aria-label={needsPermission ? t('process.authorizeIo') : t('process.retryIo')} isDisabled={busy} onClick={requestSampling} />
      )}
    </div>
  )
}

export default function InstanceDetailPage(props: DetailProps) {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const [dialog, setDialog] = useState<'shortcut' | 'remove' | 'export' | 'updateLogin' | null>(null)
  const [shortcutBusy, setShortcutBusy] = useState(false)
  const { profile, runtime, sampledAt, metrics, sampling, processes, logs } = props
  if (!profile) return (
    <EmptyState title={t('instances.missing')} description={t('instances.missingHelp')}
      actions={<Button href="#/instances" variant="primary" label={t('instances.back')} />} />
  )
  const uptime = formatUptime(runtime?.startedAt, sampledAt, locale)
  const appliedProxy = runtime?.appliedProxy
  const sourceInstance = profile.source === 'default'
  const proxyPending = appliedProxy
    ? appliedProxy.mode !== profile.proxy.mode || (profile.proxy.mode === 'manual' && appliedProxy.url !== profile.proxy.url)
    : sourceInstance && runtime?.state === 'running' && profile.proxy.mode !== 'system'
  const launchProxy = appliedProxy
    ? runtime?.proxy || t(sourceInstance && appliedProxy.mode === 'system' ? 'proxy.system' : 'proxy.direct')
    : t('instances.launchProxyUnknown')
  return (
    <section aria-label={t('instances.detail')} className="flex min-w-0 flex-col gap-3 text-sm">
      <section aria-labelledby="profile-config-heading" className="min-w-0 rounded-md border">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
          <h2 id="profile-config-heading" className="font-medium">{t('instances.configuration')}</h2>
          <dl aria-label={t('process.uptime')} className="ml-auto flex min-w-0 items-center gap-2 text-xs tabular-nums">
            <dt>{t('process.runningFor')}</dt><dd title={uptime} className="truncate">{uptime}</dd>
          </dl>
        </header>
        <div className="flex flex-col gap-3 p-3">
          {props.missing && <div className="flex items-center gap-2 text-sm" role="status">
            {t('sources.unavailable')}
            <Button size="sm" label={t('instances.openSettings')} href="#/settings/environment" />
          </div>}
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 [&>dt]:text-(--color-text-secondary)">
            <dt>{t('instances.appType')}</dt><dd>{appLabels[profile.app]}</dd>
            {profile.note && <><dt>{t('instances.note')}</dt><dd className="break-all select-text">{profile.note}</dd></>}
            <dt>{t('instances.dataLocation')}</dt><dd className={sourceInstance ? '' : 'break-all select-text'}>
              {sourceInstance ? t('instances.sourceManagesData', { app: appLabels[profile.app] }) : profile.root}
            </dd>
            <dt>{t('instances.proxyConfiguration')}</dt><dd>
              {t(`proxy.${profile.proxy.mode}`)}
              {profile.proxy.mode === 'manual' && <span className="break-all select-text"> · {profile.proxy.url}</span>}
              {proxyPending && <Badge className="ml-2" label={t('instances.restartPending')} />}
            </dd>
            <dt>{t('instances.launchProxy')}</dt><dd className={runtime?.proxy ? 'break-all select-text' : ''}>{launchProxy}</dd>
            <dt>{t('instances.startedAt')}</dt><dd>{runtime?.startedAt ? new Date(runtime.startedAt).toLocaleString(locale) : '—'}</dd>
            <dt>{t('instances.id')}</dt><dd className="break-all text-xs select-text">{profile.id}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" label={t('instances.edit')} tooltip={t('sidebar.edit')} icon={<Pencil size={16} />} onClick={props.openEditor} />
            <Button size="sm" label={t('instances.detailData')} tooltip={t('instances.openData')}
              icon={<FolderOpen size={16} />} onClick={() => props.openFolder(profile.id)} />
            <Button size="sm" label={t('instances.detailShortcut')} tooltip={t('instances.desktopShortcut')}
              isDisabled={props.missing && sourceInstance} icon={<Link size={16} />} onClick={() => setDialog('shortcut')} />
            <Button size="sm" label={t('instances.detailExport')} tooltip={t('instances.export')}
              isDisabled={props.missing && sourceInstance} icon={<Download size={16} />} onClick={() => setDialog('export')} />
            <Button size="sm" label={t('instances.detailUpdateLogin')} icon={<KeyRound size={16} />}
              isDisabled={!props.canUpdateLogin} tooltip={t(props.canUpdateLogin ? 'migration.updateLogin' : 'migration.stopToUpdateLogin')}
              onClick={() => setDialog('updateLogin')} />
            <Button size="sm" variant="ghost" label={t(sourceInstance ? 'sources.hide' : 'instances.detailRemove')} tooltip={t(sourceInstance ? 'sources.hideHelp' : 'instances.removeManagement')}
              icon={sourceInstance ? <EyeOff size={16} /> : <Trash size={16} />} isDisabled={!props.canRemove} onClick={() => setDialog('remove')} />
          </div>
          <p className="text-xs text-(--color-text-secondary)">{t(sourceInstance ? 'sources.hideHelp' : 'instances.removeHint')}</p>
        </div>
      </section>
      <section aria-labelledby="profile-processes-heading" className="w-full min-w-0 overflow-hidden rounded-md border">
        <header className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-y-2 border-b px-3 py-2">
          <h2 id="profile-processes-heading" className="font-medium" title={t('process.breakdownHelp')}>{t('process.title')}</h2>
          <div className="flex min-w-0 flex-col gap-2">
            <dl aria-label={t('process.resourceStatus')} className="grid min-w-0 grid-cols-3 text-right text-xs tabular-nums">
              <div className="flex flex-wrap justify-end gap-x-2"><dt>CPU</dt><dd className="min-w-[7ch]">{metrics.cpu == null ? '—' : metrics.cpu.toFixed(1) + '%'}</dd></div>
              <div className="flex flex-wrap justify-end gap-x-2"><dt title={t('process.memoryHelp')}>{t('process.memory')}</dt><dd className="min-w-[9ch]">{formatBytes(metrics.memory)}</dd></div>
              <div className="flex flex-wrap justify-end gap-x-2"><dt>{t('process.appProcesses')}</dt><dd className="min-w-[4ch]">{metrics.count}</dd></div>
            </dl>
            <SamplingStatus sampling={sampling} retry={props.retrySampling} />
          </div>
        </header>
        <InstanceProcessTable key={profile.id} processes={processes} sampling={sampling} />
      </section>
      <section aria-labelledby="profile-logs-heading" className="min-w-0 rounded-md border">
        <header className="border-b px-3 py-2"><h2 id="profile-logs-heading" className="font-medium">{t('instances.recentActivity')}</h2></header>
        <div className="p-3">
          {logs.length ? (
            <ol className="flex flex-col gap-2">
              {logs.map((log, index) => <li key={index} className="flex flex-wrap gap-x-4 gap-y-1">
                <time className="text-(--color-text-secondary)" dateTime={log.time}>{new Date(log.time).toLocaleString(locale)}</time>
                <span className="select-text">{log.message}</span>
              </li>)}
            </ol>
          ) : <p className="text-(--color-text-secondary)">{t('instances.noActivity')}</p>}
        </div>
      </section>
      {dialog === 'shortcut' && <ShortcutDialog profile={profile} createShortcut={props.createShortcut}
        busy={shortcutBusy} onBusyChange={setShortcutBusy} close={() => setDialog(null)} />}
      {dialog === 'export' && <InstanceExportDialog profile={profile} onExported={props.onExported} close={() => setDialog(null)} />}
      {dialog === 'updateLogin' && <InstanceLoginUpdateDialog profile={profile} canUpdate={props.canUpdateLogin}
        onUpdated={props.onLoginUpdated} close={() => setDialog(null)} />}
      <AlertDialog isOpen={dialog === 'remove'} onOpenChange={open => { if (!open) setDialog(null) }}
        title={t(sourceInstance ? 'sources.confirmHide' : 'instances.removeConfirmation', { name: profile.name })} description={t(sourceInstance ? 'sources.hideHelp' : 'instances.removeHelp')}
        cancelLabel={t('common.cancel')} actionLabel={t(sourceInstance ? 'sources.hide' : 'instances.remove')} onAction={() => { setDialog(null); if (props.canRemove) void props.remove(profile.id) }} />
    </section>
  )
}
