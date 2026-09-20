import { useEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Field } from '@astryxdesign/core/Field'
import { appLabels, type Request, type SessionMaintenance } from '@multi-awe/shared'
import SettingsRow from '@/components/SettingsRow'
import { desktop, native } from '@/services/native'
import { useManagerStore } from '@/stores/manager'

const statusLabels = {
  idle: '尚未执行',
  running: '正在维护',
  verified: '官方已确认会话可用',
  requested: '已请求刷新，续期未确认',
  awakened: '已唤起客户端，续期未确认',
  active: '客户端已在运行，续期未确认',
  needsLogin: '需要重新登录',
  unsupported: '当前登录方式不支持维护',
  error: '执行失败',
} satisfies Record<SessionMaintenance['profiles'][number]['status'], string>

type Change = Extract<Request, { action: 'setSessionMaintenance' | 'runSessionMaintenance' }>

function displayTime(value: string | null, fallback: string) {
  return value ? <time dateTime={value}>{new Date(value).toLocaleString()}</time> : fallback
}

export default function SessionMaintenancePanel() {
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

  if (!desktop) return <p>请在 MultiAWE 桌面应用中设置登录维护。</p>
  if (!snapshot) return readError ? <p role="alert">{readError}</p> : <p role="status">正在读取维护计划…</p>
  const intervalValue = intervalDraft ?? String(snapshot.intervalDays)
  const days = Number(intervalValue)
  const valid = Number.isInteger(days) && days >= 1 && days <= 30
  const isEnabled = (id: string) => enabledDraft[id] ?? snapshot.enabledIds.includes(id)
  const changed = days !== snapshot.intervalDays || snapshot.profiles.some(({ id }) => isEnabled(id) !== snapshot.enabledIds.includes(id))

  return <div className="grid min-w-0 gap-4">
    <SettingsRow title="自动维护计划">
      <Field label="执行间隔（天）" inputID="maintenance-interval"
        description="首次维护在保存计划后的指定天数执行。ChatGPT 在后台请求刷新。Antigravity 会打开客户端并保持运行。已运行的实例会跳过本轮。"
        status={!valid ? { type: 'error', message: '请输入 1 至 30 之间的整数。' } : undefined}>
        <input id="maintenance-interval" type="number" min={1} max={30} step={1}
          className="h-8 w-24 rounded-md border border-(--color-border-emphasized) bg-(--color-background-surface) px-2 text-sm"
          aria-invalid={!valid} disabled={!!pending} value={intervalValue} onChange={event => setIntervalDraft(event.currentTarget.value)} />
      </Field>
      {snapshot.profiles.map(item => {
        const profile = manager.profiles.find(p => p.id === item.id)
        if (!profile) return null
        const running = pending === item.id || item.status === 'running'
        const paused = (item.status === 'needsLogin' || item.status === 'unsupported') && snapshot.enabledIds.includes(item.id)
        const label = running ? statusLabels.running : statusLabels[item.status]
        return <section key={item.id} aria-label={profile.name} className="grid min-w-0 gap-2 border-t pt-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h4 className="break-words font-medium">{profile.name}</h4>
              <p className="text-xs text-muted-foreground">{appLabels[profile.app]}</p>
            </div>
            <Button size="sm" label={running ? '执行中…' : '立即执行'} isDisabled={!!pending || running}
              onClick={() => void change({ action: 'runSessionMaintenance', id: item.id })} />
          </div>
          <CheckboxInput label="自动维护" value={isEnabled(item.id)} isDisabled={!!pending}
            onChange={enabled => setEnabledDraft(current => ({ ...current, [item.id]: enabled }))} />
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt>执行状态</dt><dd role="status">{label}</dd>
            <dt>上次尝试</dt><dd>{displayTime(item.lastAttemptAt, '尚无记录')}</dd>
            <dt>下次计划</dt><dd>{displayTime(item.nextDueAt, paused ? '已暂停' : '尚无计划')}</dd>
          </dl>
          {item.message && <p className="break-words text-muted-foreground">{item.message}</p>}
          {item.status === 'needsLogin' && <p>请在原实例重新登录并退出该客户端，然后点击“立即执行”验证会话。</p>}
        </section>
      })}
      {!snapshot.profiles.length && <p>添加 ChatGPT 或 Antigravity 实例后，可在此启用自动维护。</p>}
      <div className="flex justify-end">
        <Button size="sm" variant="primary" label={pending === 'save' ? '保存中…' : '保存计划'}
          isDisabled={!valid || !changed || !!pending} onClick={() => void change({
            action: 'setSessionMaintenance', intervalDays: days, enabledIds: snapshot.profiles.map(p => p.id).filter(isEnabled),
          })} />
      </div>
    </SettingsRow>
    {(actionError || readError) && <p role="alert" className="text-sm text-destructive">{actionError || readError}</p>}
  </div>
}
