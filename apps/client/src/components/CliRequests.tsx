import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Button } from '@astryxdesign/core/Button'
import { useTranslate } from '@/i18n'
import { getManagerStore, useManagerStore } from '@/stores/manager'
import InstanceExportDialog from './InstanceExportDialog'
import InstanceLoginUpdateDialog from './InstanceLoginUpdateDialog'
import ProfileEditor from './ProfileEditor'

type Pending = {
  nonce: string
  command: string
  args: Record<string, string>
  target?: { name: string; app: string; id: string; source: string }
  impact?: string
  form: boolean
}
type Form = { command: string; id: string }

export default function CliRequests() {
  const t = useTranslate()
  const manager = useManagerStore()
  const [pending, setPending] = useState<Pending>()
  const [form, setForm] = useState<Form>()

  useEffect(() => {
    let disposed = false
    let generation = 0
    const store = getManagerStore()
    async function reload() {
      const current = ++generation
      const value = await invoke<Pending | null>('cli_pending')
      if (!disposed && current === generation) setPending(value ?? undefined)
    }
    const listeners = [
      listen<Form>('cli-form', e => { if (!disposed) setForm(e.payload) }),
      listen('cli-changed', () => {
        void store.refresh()
        void store.refreshLogs().catch(store.report)
      }),
      listen('cli-pending', () => void reload().catch(store.report)),
    ]
    void Promise.all(listeners).then(reload).catch(store.report)
    return () => {
      disposed = true
      for (const listener of listeners) void listener.then(stop => stop()).catch(store.report)
    }
  }, [])

  const impact = pending?.impact
  const warning = pending?.form ? 'cli.local' : impact === 'hideSource' ? 'cli.hide' :
    impact === 'unregisterKeepFiles' ? 'cli.remove' : impact === 'replace' ? 'cli.replace' :
    impact === 'titles' ? 'cli.titles' : 'cli.warning'
  const answer = (allow: boolean) => {
    if (!pending) return
    setPending(undefined)
    void invoke('cli_answer', { nonce: pending.nonce, allow }).catch(manager.report)
  }
  const profile = form && manager.profiles.find(p => p.id === form.id)
  const close = () => setForm(undefined)
  const done = () => { void manager.refresh(); void manager.refreshLogs().catch(manager.report) }
  return <>
    {pending && <Dialog key={pending.nonce} isOpen role="alertdialog" aria-label={t('cli.title')}
      onOpenChange={open => { if (!open) answer(false) }}>
      <DialogHeader title={t('cli.title')} />
      <div className="grid gap-3 p-4">
        <p>{t(warning)}</p>
        <strong className="break-all">{pending.command}</strong>
        {pending.target && <p className="break-all"><bdi>{pending.target.name}</bdi> · {pending.target.app} · {pending.target.source}</p>}
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-3 text-xs select-text" dir="ltr">
          {JSON.stringify(pending.args, null, 2)}
        </pre>
        <div className="flex justify-end gap-2">
          <Button size="sm" label={t('common.cancel')} onClick={() => answer(false)} />
          <Button size="sm" variant="primary" label={t('cli.approve')} isDisabled={!!form || Object.values(manager.busy).some(Boolean)}
            onClick={() => answer(true)} />
        </div>
      </div>
    </Dialog>}
    {form?.command === 'migration import' && <ProfileEditor migration close={close} />}
    {form?.command === 'migration export' && profile && <InstanceExportDialog profile={profile} onExported={done} close={close} />}
    {form?.command === 'migration update-login' && profile && <InstanceLoginUpdateDialog profile={profile}
      canUpdate={['stopped', 'error'].includes(manager.runtime(profile.id)?.state ?? '') && !manager.monitorError}
      onUpdated={done} close={close} />}
  </>
}
