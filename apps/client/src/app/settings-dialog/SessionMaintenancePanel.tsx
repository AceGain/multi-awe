import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Field } from '@astryxdesign/core/Field'
import { appLabels, type Locale, type Request, type SessionMaintenance } from '@multi-awe/shared'
import SettingsRow from '@/components/SettingsRow'
import { desktop, native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useTranslate, type MessageKey } from '@/i18n'

const statusLabels = {
  idle: 'maintenance.neverRun',
  running: 'maintenance.running',
  verified: 'maintenance.verified',
  requested: 'maintenance.requested',
  awakened: 'maintenance.launched',
  active: 'maintenance.alreadyRunning',
  needsLogin: 'maintenance.needsSignIn',
  unsupported: 'maintenance.unsupported',
  error: 'maintenance.failed',
} as const satisfies Record<SessionMaintenance['profiles'][number]['status'], MessageKey>

type Change = Extract<Request, { action: 'setSessionMaintenance' | 'runSessionMaintenance' }>

function displayTime(locale: Locale, value: string | null, fallback: string) {
  return value ? <time dateTime={value}>{new Date(value).toLocaleString(locale)}</time> : fallback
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
    } catch (reason) {
      if (version === generation.current) setActionError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (version === generation.current) {
        setPending('')
        writing.current = false
      }
    }
  }

  if (!desktop) return <p>{t('maintenance.desktopRequired')}</p>
  if (!snapshot) return readError ? <p role="alert">{readError}</p> : <p role="status">{t('maintenance.loading')}</p>
  const intervalValue = intervalDraft ?? String(snapshot.intervalDays)
  const days = Number(intervalValue)
  const valid = Number.isInteger(days) && days >= 1 && days <= 30
  const isEnabled = (id: string) => enabledDraft[id] ?? snapshot.enabledIds.includes(id)
  const changed = days !== snapshot.intervalDays || snapshot.profiles.some(({ id }) => isEnabled(id) !== snapshot.enabledIds.includes(id))

  return <div className="grid min-w-0 gap-4">
    <SettingsRow title={t('maintenance.schedule')}>
      <Field label={t('maintenance.interval')} inputID="maintenance-interval"
        description={t('maintenance.scheduleHelp')}
        status={!valid ? { type: 'error', message: t('maintenance.invalidInterval') } : undefined}>
        <input id="maintenance-interval" type="number" min={1} max={30} step={1}
          className="h-8 w-24 rounded-md border border-(--color-border-emphasized) bg-(--color-background-surface) px-2 text-sm"
          aria-invalid={!valid} disabled={!!pending} value={intervalValue} onChange={event => setIntervalDraft(event.currentTarget.value)} />
      </Field>
      {snapshot.profiles.map(item => {
        const profile = manager.profiles.find(p => p.id === item.id)
        if (!profile) return null
        const running = pending === item.id || item.status === 'running'
        const paused = (item.status === 'needsLogin' || item.status === 'unsupported') && snapshot.enabledIds.includes(item.id)
        const label = t(statusLabels[running ? 'running' : item.status])
        return <section key={item.id} aria-label={profile.name} className="grid min-w-0 gap-2 border-t pt-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h4 className="break-words font-medium">{profile.name}</h4>
              <p className="text-xs text-muted-foreground">{appLabels[profile.app]}</p>
            </div>
            <Button size="sm" label={running ? t('maintenance.runningNow') : t('maintenance.runNow')} isDisabled={!!pending || running}
              onClick={() => void change({ action: 'runSessionMaintenance', id: item.id })} />
          </div>
          <CheckboxInput label={t('maintenance.automatic')} value={isEnabled(item.id)} isDisabled={!!pending}
            onChange={enabled => setEnabledDraft(current => ({ ...current, [item.id]: enabled }))} />
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt>{t('maintenance.status')}</dt><dd role="status">{label}</dd>
            <dt>{t('maintenance.lastAttempt')}</dt><dd>{displayTime(locale, item.lastAttemptAt, t('maintenance.noAttempts'))}</dd>
            <dt>{t('maintenance.nextRun')}</dt><dd>{displayTime(locale, item.nextDueAt, paused ? t('maintenance.paused') : t('maintenance.unscheduled'))}</dd>
          </dl>
          {item.message && <p className="break-words text-muted-foreground">{item.message}</p>}
          {item.status === 'needsLogin' && <p>{t('maintenance.signInHelp')}</p>}
        </section>
      })}
      {!snapshot.profiles.length && <p>{t('maintenance.empty')}</p>}
      <div className="flex justify-end">
        <Button size="sm" variant="primary" label={pending === 'save' ? t('common.saving') : t('maintenance.saveSchedule')}
          isDisabled={!valid || !changed || !!pending} onClick={() => void change({
            action: 'setSessionMaintenance', intervalDays: days, enabledIds: snapshot.profiles.map(p => p.id).filter(isEnabled),
          })} />
      </div>
    </SettingsRow>
    {(actionError || readError) && <p role="alert" className="text-sm text-destructive">{actionError || readError}</p>}
  </div>
}
