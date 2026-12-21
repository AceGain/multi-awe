import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { VStack } from '@astryxdesign/core/Stack'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { CalendarClock, ChevronDown, CircleAlert, CircleCheck, CircleX, Info, LoaderCircle, Play, type LucideIcon } from 'lucide-react'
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
  verified: { label: 'maintenance.verified', icon: CircleCheck, color: 'text-(--color-text-success)' },
  requested: { label: 'maintenance.requested', ...info },
  awakened: { label: 'maintenance.launched', ...info },
  active: { label: 'maintenance.alreadyRunning', ...info },
  needsLogin: { label: 'maintenance.needsSignIn', ...warning },
  unsupported: { label: 'maintenance.unsupported', ...warning },
  error: { label: 'maintenance.failed', icon: CircleX, color: 'text-destructive' },
} satisfies Record<MaintenanceStatus, { label: MessageKey; icon: LucideIcon | null; color: string }>

type Change = Extract<Request, { action: 'setSessionMaintenance' | 'runSessionMaintenance' }>

const providers = [
  { app: 'chatgpt', help: 'maintenance.chatgptHelp' },
  { app: 'antigravity', help: 'maintenance.antigravityHelp' },
] as const

function displayTime(locale: Locale, value: string) {
  const date = new Date(value)
  return <time dateTime={value} title={date.toLocaleString(locale)} className="tabular-nums">
    {date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
  </time>
}

function MaintenanceResult({ item, running, enabled, locale }: {
  item: SessionMaintenanceProfile; running: boolean; enabled: boolean; locale: Locale
}) {
  const t = useTranslate()
  const status = running ? 'running' : item.status
  const { label, icon: Icon, color } = statuses[status]
  const expandable = status === 'verified' && !!item.message
  const paused = enabled && (status === 'needsLogin' || status === 'unsupported')
  const summary = <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
    <span role="status" className={`inline-flex items-center gap-1 ${color}`}>
      {Icon && <Icon size={14} aria-hidden="true" className={running ? 'shrink-0 motion-safe:animate-spin' : 'shrink-0'} />}
      {t(label)}
      {expandable && <ChevronDown size={13} aria-hidden="true" className="group-open:rotate-180" />}
    </span>
    {item.lastAttemptAt && <span>{t('maintenance.lastAttempt')} {displayTime(locale, item.lastAttemptAt)}</span>}
    {item.nextDueAt && <span>{t('maintenance.nextRun')} {displayTime(locale, item.nextDueAt)}</span>}
    {!item.nextDueAt && paused && <span>{t('maintenance.paused')}</span>}
  </span>
  return <div className="grid gap-1 text-xs leading-5 text-muted-foreground">
    {expandable
      ? <details className="group">
          <summary className="cursor-pointer list-none">{summary}</summary>
          <div className="mt-1">{item.message}</div>
        </details>
      : <>
          {summary}
          {status === item.status && item.message && <div>{item.message}</div>}
          {status === 'needsLogin' && <div>{t('maintenance.signInHelp')}</div>}
        </>}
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
  const writing = useRef(false)
  const generation = useRef(0)

  useEffect(() => {
    if (!desktop) return
    let mounted = true
    let reading = false
    async function refresh() {
      if (writing.current || reading) return
      reading = true
      const version = generation.current
      try {
        const result = await native<SessionMaintenance>({ action: 'getSessionMaintenance' })
        if (mounted && version === generation.current) {
          setSnapshot(result)
          setReadError('')
        }
      } catch (reason) {
        if (mounted && version === generation.current) setReadError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        reading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 5000)
    return () => {
      mounted = false
      generation.current++
      window.clearInterval(timer)
    }
  }, [])

  async function change(request: Change) {
    if (writing.current) return
    writing.current = true
    const version = ++generation.current
    setPending(request.action === 'setSessionMaintenance' ? 'save' : request.id)
    setActionError('')
    try {
      const result = await native<SessionMaintenance>(request)
      if (version !== generation.current) return
      setReadError('')
      setSnapshot(result)
      if (request.action === 'setSessionMaintenance') {
        setIntervalDraft(undefined)
        setEnabledDraft({})
      }
      return true
    } catch (reason) {
      if (version === generation.current) setActionError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (version === generation.current) {
        setPending('')
        writing.current = false
      }
    }
  }

  const intervalValue = intervalDraft ?? String(snapshot?.intervalDays ?? '')
  const days = Number(intervalValue)
  const valid = Number.isInteger(days) && days >= 1 && days <= 30
  const isEnabled = (id: string) => enabledDraft[id] ?? !!snapshot?.enabledIds.includes(id)
  const changed = !!snapshot && (days !== snapshot.intervalDays || snapshot.profiles.some(({ id }) => isEnabled(id) !== snapshot.enabledIds.includes(id)))
  async function save() {
    if (!snapshot || !valid || pending) return false
    return !!await change({
      action: 'setSessionMaintenance', intervalDays: days, enabledIds: snapshot.profiles.map(p => p.id).filter(isEnabled),
    })
  }
  useSettingsDraft(changed, !!pending || !valid, save)
  if (!desktop) return <p>{t('maintenance.desktopRequired')}</p>
  if (!snapshot) return readError ? <p role="alert">{readError}</p> : <p role="status">{t('maintenance.loading')}</p>
  const profiles = new Map(manager.profiles.map(profile => [profile.id, profile]))
  const entries = snapshot.profiles.flatMap(item => {
    const profile = profiles.get(item.id)
    return profile ? [{ item, profile }] : []
  })

  return <div className="grid min-w-0 gap-6">
    <VStack padding={4} data-setting="maintenance" className="rounded-lg border">
      <div className="grid gap-1.5 text-sm">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <h3 className="flex items-center gap-2 font-semibold">
            <CalendarClock size={20} aria-hidden="true" />{t('maintenance.automatic')}
          </h3>
          <label className="flex items-center gap-2">
            {t('maintenance.every')}
            <input type="number" min={1} max={30} step={1} aria-label={t('maintenance.interval')}
              className="h-8 w-16 rounded-md border border-(--color-border-emphasized) bg-(--color-background-surface) px-2 aria-invalid:border-destructive"
              aria-invalid={!valid} aria-describedby={valid ? undefined : 'maintenance-interval-error'}
              disabled={!!pending} value={intervalValue} onChange={event => setIntervalDraft(event.currentTarget.value)} />
            {t('maintenance.days', { days })}
          </label>
          <div className="ms-auto flex gap-2">
            {changed && <Button size="sm" isDisabled={!!pending} label={t('settings.undo')} onClick={() => {
              setIntervalDraft(undefined)
              setEnabledDraft({})
              setActionError('')
            }} />}
            <Button size="sm" variant="primary" label={pending === 'save' ? t('common.saving') : t('maintenance.saveSchedule')}
              isDisabled={!valid || !changed || !!pending} onClick={() => void save()} />
          </div>
        </div>
        {!valid && <div id="maintenance-interval-error" role="alert" className="text-destructive">{t('maintenance.invalidInterval')}</div>}
        <details className="text-xs leading-5 text-muted-foreground @sm/settings:ms-7">
          <summary className="w-fit cursor-pointer">{t('maintenance.rules')}</summary>
          {t('maintenance.scheduleHelp')}
        </details>
      </div>
    </VStack>
    {(actionError || readError) && <div role="alert" className="text-sm text-destructive">{actionError || readError}</div>}
    {providers.map(({ app, help }) => {
      const group = entries.filter(({ profile }) => profile.app === app)
      if (!group.length) return null
      return <section key={app} aria-label={appLabels[app]}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h3 className="flex items-center gap-2.5 text-base font-semibold">
            <AppMark app={app} branded />{appLabels[app]}
          </h3>
          <span className="text-xs text-muted-foreground">{t(help)}</span>
        </div>
        <div className="divide-y divide-border rounded-lg border px-4">
          {group.map(({ item, profile }) => {
            const running = pending === item.id || item.status === 'running'
            return <section key={item.id} aria-label={profile.name}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div className="grid min-w-0 flex-[1_1_14rem] gap-0.5 [overflow-wrap:anywhere]">
                <h4 className="text-sm font-semibold">{profile.name}</h4>
                <MaintenanceResult item={item} running={running} enabled={snapshot.enabledIds.includes(item.id)} locale={locale} />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <CheckboxInput size="sm" label={t('maintenance.automatic')} value={isEnabled(item.id)} isDisabled={!!pending}
                  onChange={enabled => setEnabledDraft(current => ({ ...current, [item.id]: enabled }))} />
                <Button size="sm" variant="ghost" width="7rem" icon={running ? undefined : <Play size={14} aria-hidden="true" />}
                  label={running ? t('maintenance.runningNow') : t('maintenance.runNow')} isDisabled={!!pending || running}
                  onClick={() => void change({ action: 'runSessionMaintenance', id: item.id })} />
              </div>
            </section>
          })}
        </div>
      </section>
    })}
    {!snapshot.profiles.length && <div className="text-sm text-muted-foreground">{t('maintenance.empty')}</div>}
  </div>
}
