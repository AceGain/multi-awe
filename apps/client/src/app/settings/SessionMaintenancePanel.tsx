import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { VStack } from '@astryxdesign/core/Stack'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Switch } from '@astryxdesign/core/Switch'
import { CalendarClock, CircleAlert, CircleCheck, CircleX, Info, LoaderCircle, Play, Power, ShieldCheck, type LucideIcon } from 'lucide-react'
import { SettingsItem } from '@/components/SettingsRow'
import { appLabels, type Locale, type MaintenanceStatus, type Request, type SessionMaintenance, type SessionMaintenanceProfile } from '@multi-awe/shared'
import { AppMark } from '@/components/InstanceMark'
import { desktop, native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useSettingsDraft } from './SettingsDrafts'
import { useTranslate, type MessageKey } from '@/i18n'

const info = { icon: Info, color: 'text-(--color-text-info)' }
const warning = { icon: CircleAlert, color: 'text-warning' }
const statuses = {
  idle: { label: 'maintenance.neverRun', icon: null, color: '' },
  running: { label: 'maintenance.running', icon: LoaderCircle, color: info.color },
  completed: { label: 'maintenance.completed', icon: CircleCheck, color: 'text-(--color-text-success)' },
  takenOver: { label: 'maintenance.takenOver', ...info },
  interrupted: { label: 'maintenance.interrupted', ...warning },
  error: { label: 'maintenance.failed', icon: CircleX, color: 'text-destructive' },
} satisfies Record<MaintenanceStatus, { label: MessageKey; icon: LucideIcon | null; color: string }>

type Change = Extract<Request, { action: 'setMaintenanceEnabled' | 'setMaintenanceAutoBackup' | 'setSessionMaintenance' | 'disableSessionMaintenance' | 'runSessionMaintenance' | 'restoreMaintenanceBackup' | 'takeOverSessionMaintenance' }>

const providers = ['chatgpt', 'antigravity', 'claude'] as const

function displayTime(locale: Locale, value: string) {
  const date = new Date(value)
  return <time dateTime={value} title={date.toLocaleString(locale)} className="tabular-nums">
    {date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
  </time>
}

function MaintenanceResult({ item, running, selected, enabled, locale }: {
  item: SessionMaintenanceProfile; running: boolean; selected: boolean; enabled: boolean; locale: Locale
}) {
  const t = useTranslate()
  const status = running ? 'running' : item.status
  const starting = running && item.status !== 'running'
  const trigger = starting ? 'manual' : item.lastTrigger
  const { label, icon: Icon, color } = statuses[status]
  const reason = status === 'idle'
    ? t(!selected ? 'maintenance.disabled' : enabled ? 'maintenance.waiting' : 'maintenance.paused')
    : status === 'running'
      ? t('maintenance.runningHelp')
      : item.message
  const summary = <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <span role="status" className={`inline-flex items-center gap-1 ${color}`}>
      {Icon && <Icon size={14} aria-hidden="true" className={running ? 'shrink-0 motion-safe:animate-spin' : 'shrink-0'} />}
      {t(label)}
    </span>
    {status !== 'idle' && <span>
      {t(trigger === 'automatic' ? 'maintenance.bySchedule' : trigger === 'manual' ? 'maintenance.byHand' : 'maintenance.unknownTrigger')}
    </span>}
    {!starting && item.lastAttemptAt && <span>{t('maintenance.lastAttempt')} {displayTime(locale, item.lastAttemptAt)}</span>}
    {item.nextDueAt && <span>{t('maintenance.nextRun')} {displayTime(locale, item.nextDueAt)}</span>}
  </span>
  return <div className="grid gap-1 text-xs leading-5 text-muted-foreground">
    {summary}
    {reason && <div>{reason}</div>}
  </div>
}

export default function SessionMaintenancePanel() {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const manager = useManagerStore()
  const [snapshot, setSnapshot] = useState<SessionMaintenance>()
  const [intervalDraft, setIntervalDraft] = useState<string>()
  const [enabledDraft, setEnabledDraft] = useState<Record<string, boolean>>({})
  const [pending, setPending] = useState('')
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [restore, setRestore] = useState<{ id: string; name: string; time: string }>()
  const [restored, setRestored] = useState('')
  const active = useRef(new Set<string>())
  const [busy, setBusy] = useState(new Set<string>())
  const [conflict, setConflict] = useState(false)
  const generation = useRef(0)
  const revision = useRef<number | undefined>(undefined)
  const [controlError, setControlError] = useState('')

  function acceptPlan(result: SessionMaintenance, source?: Change) {
    // Replies can arrive out of order when a cancellation overtakes a save.
    const previous = revision.current
    if (previous !== undefined && result.planRevision < previous) return false
    const saved = source?.action === 'setSessionMaintenance'
    const ownEdit = source && source.action !== 'runSessionMaintenance'
    if (saved || !result.enabled) {
      setIntervalDraft(undefined)
      setEnabledDraft({})
      setConflict(false)
    } else if (previous !== undefined && result.planRevision > previous + (ownEdit ? 1 : 0)) {
      setConflict(true)
    }
    revision.current = result.planRevision
    setSnapshot(result)
    setReadError('')
    return true
  }

  const maintaining = snapshot?.profiles.some(item => item.status === 'running') ?? false

  useEffect(() => {
    if (!desktop) return
    let mounted = true
    let reading = false
    async function refresh() {
      if (reading) return
      reading = true
      const version = generation.current
      try {
        const result = await native<SessionMaintenance>({ action: 'getSessionMaintenance' })
        if (mounted && version === generation.current) acceptPlan(result)
      } catch (reason) {
        if (mounted && version === generation.current) setReadError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        reading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, maintaining ? 1000 : 5000)
    return () => {
      mounted = false
      window.clearInterval(timer)
    }
  }, [maintaining])

  async function change(request: Change) {
    const key = request.action === 'takeOverSessionMaintenance' ? 'take:' + request.id
      : request.action === 'disableSessionMaintenance' ? 'off:' + request.id
      : request.action === 'setMaintenanceEnabled' ? 'master' : 'regular'
    if (active.current.has(key)) return false
    active.current.add(key)
    setBusy(new Set(active.current))
    generation.current++
    if (key === 'regular') {
      setPending(request.action === 'runSessionMaintenance' ? request.id : request.action)
      setActionError('')
      setRestored('')
    } else setControlError('')
    try {
      if (request.action === 'restoreMaintenanceBackup') {
        await native(request)
        setRestored(request.id)
        return true
      }
      if (request.action === 'takeOverSessionMaintenance') {
        await native(request)
        return true
      }
      const result = await native<SessionMaintenance>(request)
      return acceptPlan(result, request)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      if (key === 'regular') setActionError(message)
      else setControlError(request.action === 'disableSessionMaintenance' ? t('maintenance.disableFailed') + ' ' + message : message)
      if (request.action === 'setSessionMaintenance') {
        try {
          acceptPlan(await native<SessionMaintenance>({ action: 'getSessionMaintenance' }))
        } catch (error) {
          setReadError(String(error))
        }
      }
      return false
    } finally {
      generation.current++
      active.current.delete(key)
      setBusy(new Set(active.current))
      if (key === 'regular') setPending('')
    }
  }

  const enabled = snapshot?.enabled ?? false
  const intervalValue = (enabled ? intervalDraft : undefined) ?? String(snapshot?.intervalDays ?? '')
  const days = Number(intervalValue)
  const valid = Number.isInteger(days) && days >= 1 && days <= 30
  const isEnabled = (id: string) => (enabled ? enabledDraft[id] : undefined) ?? !!snapshot?.enabledIds.includes(id)
  const changed = !!snapshot?.enabled && (days !== snapshot.intervalDays || snapshot.profiles.some(({ id }) => isEnabled(id) !== snapshot.enabledIds.includes(id)))
  useEffect(() => {
    if (!changed) setConflict(false)
  }, [changed, snapshot?.planRevision])
  const saveBlocked = !valid || conflict || busy.size > 0
  function toggle(id: string, checked: boolean) {
    if (!snapshot?.enabled || (checked && active.current.has('regular'))) return
    // Only opt-ins are drafts. Removing a persisted schedule must not submit
    // other pending selections or the (possibly invalid) interval editor.
    setEnabledDraft(current => {
      const next = { ...current }
      if (checked) next[id] = true
      else delete next[id]
      return next
    })
    if (!checked && (snapshot.enabledIds.includes(id) || pending === 'setSessionMaintenance')) {
      void change({ action: 'disableSessionMaintenance', id })
    }
  }
  async function save() {
    if (!snapshot?.enabled || saveBlocked) return false
    return !!await change({
      action: 'setSessionMaintenance', planRevision: snapshot.planRevision, intervalDays: days, enabledIds: snapshot.profiles.map(p => p.id).filter(isEnabled),
    })
  }
  useSettingsDraft(changed, saveBlocked, save)
  if (!desktop) return <p>{t('maintenance.desktopRequired')}</p>
  if (!snapshot) return readError ? <p role="alert">{readError}</p> : <p role="status">{t('maintenance.loading')}</p>
  const profiles = new Map(manager.profiles.map(profile => [profile.id, profile]))
  const entries = snapshot.profiles.flatMap(item => {
    const profile = profiles.get(item.id)
    return profile ? [{ item, profile }] : []
  })

  return <div className="grid min-w-0 gap-6">
    <VStack paddingInline={4} gap={0} data-setting="maintenance" className="divide-y divide-border rounded-lg border">
      <div className="py-3">
        <SettingsItem icon={<Power size={18} />} label={t('maintenance.enable')} description={t('maintenance.enableHelp')}
          end={<Switch label={t('maintenance.enable')} isLabelHidden value={enabled} isDisabled={busy.has('master')}
            onChange={value => void change({ action: 'setMaintenanceEnabled', enabled: value })} />} />
      </div>
      <div className="py-3">
        <SettingsItem icon={<ShieldCheck size={18} />} label={t('maintenance.autoBackup')} description={t('maintenance.backupHelp')}
          end={<Switch label={t('maintenance.autoBackup')} isLabelHidden value={snapshot.autoBackup} isDisabled={!enabled || !!pending}
            onChange={value => void change({ action: 'setMaintenanceAutoBackup', enabled: value })} />} />
      </div>
      <div className="grid gap-1.5 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <h3 className="flex items-center gap-3 font-medium">
            <CalendarClock size={20} aria-hidden="true" className="text-muted-foreground" />{t('maintenance.frequency')}
          </h3>
          <label className="flex items-center gap-2">
            {t('maintenance.every')}
            <input type="number" min={1} max={30} step={1} aria-label={t('maintenance.interval')}
              className="h-8 w-16 rounded-md border border-(--color-border-emphasized) bg-(--color-background-surface) px-2 aria-invalid:border-destructive"
              aria-invalid={!valid} aria-describedby={valid ? undefined : 'maintenance-interval-error'}
              disabled={!enabled || !!pending} value={intervalValue} onChange={event => setIntervalDraft(event.currentTarget.value)} />
            {t('maintenance.days', { days })}
          </label>
          <div className="ms-auto flex gap-2">
            {changed && <Button size="sm" isDisabled={!!pending} label={t('settings.undo')} onClick={() => {
              setIntervalDraft(undefined)
              setEnabledDraft({})
              setActionError('')
            }} />}
            <Button size="sm" variant="primary" label={pending === 'setSessionMaintenance' ? t('common.saving') : t('maintenance.saveSchedule')}
              isDisabled={!changed || saveBlocked} onClick={() => void save()} />
          </div>
        </div>
        {conflict && changed && <div className="flex flex-wrap items-center justify-between gap-2">
          <span role="alert" className="text-sm">{t('maintenance.conflict')}</span>
          <Button size="sm" label={t('maintenance.reviewed')} onClick={() => {
            setConflict(false)
            setActionError('')
          }} />
        </div>}
        {!valid && <div id="maintenance-interval-error" role="alert" className="text-destructive">{t('maintenance.invalidInterval')}</div>}
        {enabled && <p className="text-xs leading-5 text-muted-foreground @sm/settings:ms-8">{t('maintenance.saveHelp')}</p>}
      </div>
    </VStack>
    {controlError && <div role="alert" className="text-sm text-destructive">{controlError}</div>}
    {(actionError || readError) && <div role="alert" className="text-sm text-destructive">{actionError || readError}</div>}
    {providers.map(app => {
      const group = entries.filter(({ profile }) => profile.app === app)
      if (!group.length) return null
      return <section key={app} aria-label={appLabels[app]}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h3 className="flex items-center gap-2.5 text-base font-semibold">
            <AppMark app={app} branded />{appLabels[app]}
          </h3>
        </div>
        <div className="divide-y divide-border rounded-lg border px-4">
          {group.map(({ item, profile }) => {
            const running = pending === item.id || item.status === 'running'
            return <section key={item.id} aria-label={profile.name}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="grid min-w-0 flex-[1_1_14rem] gap-0.5 [overflow-wrap:anywhere]">
                <h4 className="text-sm font-semibold">{profile.name}</h4>
                <MaintenanceResult item={item} running={running} selected={snapshot.enabledIds.includes(item.id)} enabled={enabled} locale={locale} />
                {item.backupExtras && <div className="text-xs text-muted-foreground">{t('maintenance.backupExtras')}</div>}
                {item.backupCleanupPending && <div role="alert" className="text-xs text-destructive">{t('maintenance.cleanupPending')}</div>}
                {item.backupUnavailable && <div role="alert" className="text-xs text-destructive">{t('maintenance.backupUnavailable')}</div>}
                {enabled && isEnabled(item.id) && !snapshot.enabledIds.includes(item.id) &&
                  <span className="text-xs text-muted-foreground">{t('maintenance.unsaved')}</span>}
                {!!item.backupTimes?.length && <details className="text-xs leading-5 text-muted-foreground">
                  <summary className="w-fit cursor-pointer">{t('maintenance.backups')} · {displayTime(locale, item.backupTimes[0])}</summary>
                  {item.backupTimes.map(time => <div key={time} className="flex flex-wrap items-center gap-2">
                    <time dateTime={time}>{new Date(time).toLocaleString(locale)}</time>
                    <Button size="sm" variant="ghost" label={t('maintenance.restoreBackup')} isDisabled={!!pending || running}
                      onClick={() => setRestore({ id: item.id, name: profile.name, time })} />
                  </div>)}
                </details>}
                {restored === item.id && <p role="status" className="text-xs text-(--color-text-success)">{t('migration.loginUpdated')}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <CheckboxInput size="sm" label={t('maintenance.automatic')} value={isEnabled(item.id)}
                  isDisabled={!enabled || busy.has('off:' + item.id) || (!!pending && !isEnabled(item.id))}
                  onChange={value => toggle(item.id, value)} />
                <Button size="sm" variant="ghost" width="7rem" icon={running ? undefined : <Play size={14} aria-hidden="true" />}
                  label={running ? t('maintenance.takeOver') : t('maintenance.runNow')} isDisabled={running ? !item.lastAttemptAt || item.status !== 'running' || busy.has('take:' + item.id) : !!pending}
                  onClick={() => void change(running && item.lastAttemptAt
                    ? { action: 'takeOverSessionMaintenance', id: item.id, attempt: item.lastAttemptAt }
                    : { action: 'runSessionMaintenance', id: item.id })} />
              </div>
            </section>
          })}
        </div>
      </section>
    })}
    {!snapshot.profiles.length && <div className="text-sm text-muted-foreground">{t('maintenance.empty')}</div>}
    {restore && <AlertDialog isOpen onOpenChange={open => { if (!open) setRestore(undefined) }}
      title={t('maintenance.restoreTitle', { name: restore.name })}
      description={t('maintenance.restoreHelp', { time: new Date(restore.time).toLocaleString(locale) })}
      cancelLabel={t('common.cancel')} actionLabel={t('maintenance.restoreBackup')} actionVariant="primary"
      onAction={() => {
        setRestore(undefined)
        void change({ action: 'restoreMaintenanceBackup', id: restore.id, time: restore.time })
      }} />}
  </div>
}
