import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { useToast } from '@astryxdesign/core/Toast'
import { CircleCheck, CircleAlert, Info, TriangleAlert } from 'lucide-react'
import { useOpenSettings } from '@/lib/settings-navigation'
import { desktop } from '@/services/native'
import { listenForNotices, notify } from '@/services/notifications'
import { useManagerStore } from '@/stores/manager'
import { useUpdateStore } from '@/stores/updates'
import { useTranslate } from '@/i18n'

const icons = { success: CircleCheck, warning: TriangleAlert, error: CircleAlert, info: Info }

export default function AppNotifications({ inSettings }: { inSettings: boolean }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const openSettings = useOpenSettings()
  const latestOpenSettings = useRef(openSettings)
  const { status: update } = useUpdateStore()
  const notifiedVersion = useRef<string | null>(null)
  const toast = useToast()
  const active = useRef(new Map<string, () => void>())
  useLayoutEffect(() => { latestOpenSettings.current = openSettings }, [openSettings])
  useLayoutEffect(() => listenForNotices(event => {
    if (event.kind === 'dismiss') {
      active.current.get(event.id)?.()
      active.current.delete(event.id)
      return
    }
    const { options, message, kind } = event
    const Icon = icons[kind]
    const { id, description, duration = 4000, action } = options
    const dismiss = toast({
      uniqueID: id, collisionBehavior: 'overwrite', type: kind === 'error' ? 'error' : 'info',
      isAutoHide: Number.isFinite(duration), autoHideDuration: Number.isFinite(duration) ? duration : undefined,
      body: <div className="flex items-start gap-2">
        <Icon size={16} aria-hidden="true" color={`var(--color-icon-${kind})`} className="mt-0.5 shrink-0" />
        <div><strong>{message}</strong>{description && <p className="text-(--color-text-secondary) whitespace-pre-wrap break-words">{description}</p>}</div>
      </div>,
      endContent: action && <Button size="sm" label={action.label} onClick={() => { dismiss(); action.onClick() }} />,
      onHide: () => { if (id && active.current.get(id) === dismiss) active.current.delete(id) },
    })
    if (id) active.current.set(id, dismiss)
  }), [toast])

  useEffect(() => {
    if (inSettings || update?.phase !== 'available') {
      notify.dismiss('desktop-update')
      if (inSettings && update?.phase === 'available' && update.version) notifiedVersion.current = update.version
      return
    }
    if (!update.version || notifiedVersion.current === update.version) return
    notifiedVersion.current = update.version
    notify.info(t('updates.phase.available', { version: update.version }), {
      id: 'desktop-update',
      duration: 10000,
      action: { label: t('updates.title'), onClick: () => latestOpenSettings.current('general', 'updates') },
    })
  }, [t, update, inSettings])

  const { notice, error, errorCode, monitorError } = manager
  const configured = !!manager.config
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  useEffect(() => {
    if (!notice) return
    notify.success(notice, { id: 'manager-notice' })
    manager.notice = ''
  }, [manager, notice])
  useEffect(() => {
    const recovery = !!error && (!configured || errorCode === 'CONFIG_CORRUPT')
    setRecoveryOpen(recovery)
    if (error && !recovery) notify.error(t('common.operationFailed'), { id: 'manager-error', description: error, duration: 8000 })
    else notify.dismiss('manager-error')
  }, [error, errorCode, configured, t])
  useEffect(() => {
    if (!monitorError) return
    notify.error(t('monitor.unavailable'), { id: 'monitor-error', description: t('monitor.staleSample', { error: monitorError }),
      duration: Infinity, action: { label: t('common.retry'), onClick: () => void manager.refresh() } })
    return () => notify.dismiss('monitor-error')
  }, [manager, monitorError, t])
  const timeouts = JSON.stringify((manager.snapshot?.profiles ?? []).filter(p => p.state !== 'stopped' && p.error?.includes('停止超时'))
    .map(p => [p.id, manager.profiles.find(item => item.id === p.id)?.name ?? t('instances.instance')]))
  useEffect(() => {
    const entries: [string, string][] = JSON.parse(timeouts)
    for (const [id, name] of entries) notify.error(t('monitor.instanceStopTimeout', { name }), { id: 'stop-timeout-' + id, duration: Infinity,
      description: t('monitor.stopTimeoutHelp'),
      action: { label: t('instances.forceStop'), onClick: () => void manager.action(id, 'forceStop') } })
    return () => { for (const [id] of entries) notify.dismiss('stop-timeout-' + id) }
  }, [manager, timeouts, t])
  useEffect(() => {
    if (desktop) return
    notify.info(t('workspace.browserPreview'), { id: 'preview', description: t('workspace.browserPreviewHelp'), duration: 8000 })
    return () => notify.dismiss('preview')
  }, [t])
  return <Dialog isOpen={!inSettings && recoveryOpen} purpose="required" role="alertdialog" aria-label={t('settings.configFailed')}
    onOpenChange={open => { if (!manager.loading) setRecoveryOpen(open) }}>
    <DialogHeader title={t('settings.configFailed')} />
    <p className="whitespace-pre-wrap break-all">{error}</p>
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      <Button label={t('common.close')} isDisabled={manager.loading} onClick={() => setRecoveryOpen(false)} />
      <Button label={t('settings.reload')} isDisabled={manager.loading} onClick={() => void manager.load()} />
      {errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable && <Button label={t('settings.restore')} variant="primary"
        isDisabled={manager.loading} onClick={() => void manager.load('restore')} />}
    </div>
  </Dialog>
}
