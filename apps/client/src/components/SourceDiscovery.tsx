import { useState } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Button } from '@astryxdesign/core/Button'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { appLabels, type ProfileInput, type SourceReport } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { chooseDirectory } from '@/services/native'
import { useTranslate } from '@/i18n'

type App = ProfileInput['app']

export function SourceReview() {
  const manager = useManagerStore()
  const [deferred, setDeferred] = useState(false)
  const pending = manager.sources.filter(report => report.pending)
  if (deferred || !pending.length || manager.loading || manager.errorCode === 'CONFIG_CORRUPT') return null
  return <ReviewDialog key={pending.map(item => item.app).join()} pending={pending} defer={() => setDeferred(true)} />
}

function ReviewDialog({ pending, defer }: { pending: SourceReport[]; defer: () => void }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const [selected, setSelected] = useState<App[]>([])
  const busy = !!manager.busy.sources
  const apply = (apps: App[]) => void manager.changeSource({ action: 'reviewSources', selected: apps })
  return <Dialog isOpen purpose="required" onOpenChange={open => { if (!open && !busy) defer() }} width={440} aria-label={t('sources.review')}>
    <DialogHeader title={t('sources.review')} />
    <p className="my-3 text-sm">{t('sources.reviewHelp')}</p>
    <div className="grid gap-3">
      {pending.map(({ app }) => <CheckboxInput key={app} label={appLabels[app]} isDisabled={busy}
        value={selected.includes(app)} onChange={checked => setSelected(current => checked ? [...current, app] : current.filter(a => a !== app))} />)}
    </div>
    {manager.error && <p role="alert" className="mt-2 text-sm text-destructive">{manager.error}</p>}
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      <Button label={t('updates.later')} isDisabled={busy} onClick={defer} />
      <Button label={t('sources.skip')} isDisabled={busy} onClick={() => apply([])} />
      <Button label={t('sources.accept')} variant="primary" isDisabled={busy || !selected.length} onClick={() => apply(selected)} />
    </div>
  </Dialog>
}

export function SourceOptions({ app, close }: { app: App; close?: () => void }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const [confirm, setConfirm] = useState(false)
  const [candidate, setCandidate] = useState<string | null | undefined>()
  const [choosing, setChoosing] = useState(false)
  const report = manager.sources.find(item => item.app === app)
  const profile = manager.profiles.find(item => item.app === app && item.source === 'default')
  const busy = !!manager.busy.sources || manager.loading || choosing
  const name = appLabels[app]
  const autoConnect = !report?.hidden && !report?.pending
  const toggleLabel = profile ? 'sources.hide' : !report?.issue ? 'sources.show'
    : autoConnect ? 'sources.disableAuto' : 'sources.enableAuto'
  async function toggle(show: boolean) {
    if (await manager.changeSource({ action: 'setSourceVisible', app, visible: show })) close?.()
  }
  async function browse() {
    setChoosing(true)
    try {
      const dir = await chooseDirectory()
      if (dir) setCandidate(dir)
    } catch (reason) { manager.report(reason) }
    finally { setChoosing(false) }
  }
  if (!report) return null
  return <div className="grid min-w-0 gap-2 text-sm">
    {report.issue && <p role="status" className="text-(--color-text-secondary)">
      {t(`sources.${report.issue}`)} {app === 'chatgpt' ? t('sources.packageHelp') : t(app === 'claude' ? 'sources.claudeHelp' : 'sources.antigravityHelp')}
    </p>}
    {!profile && !report.issue && <p className="text-(--color-text-secondary)">{t('sources.ready', { name })}</p>}
    {report.root && <p className="select-text break-all text-xs">{t('sources.pinned', { path: report.root })}</p>}
    <div className={close ? 'flex flex-wrap gap-2' : 'flex flex-wrap justify-end gap-2'}>
      {close && profile && <Button size="sm" label={t('sources.view')} href={'#/instances/' + profile.id} onClick={close} />}
      {(!close || !autoConnect) && <Button size="sm" isDisabled={busy}
        label={t(toggleLabel)}
        onClick={() => profile ? setConfirm(true) : void toggle(!autoConnect || !report.issue)} />}
      {close && report.issue && <Button size="sm" isDisabled={busy} label={t('settings.redetect')} onClick={() => void manager.load()} />}
      {app !== 'chatgpt' && (!close || report.issue) && <Button size="sm" isDisabled={busy}
        label={t('sources.locate')} onClick={() => void browse()} />}
      {report.root && <Button size="sm" label={t('sources.reset')} isDisabled={busy} onClick={() => setCandidate(null)} />}
    </div>
    {report.suggestions.map(root => <div key={root} className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 select-text break-all text-xs">{root}</span>
      <Button size="sm" label={t('sources.use')} isDisabled={busy} onClick={() => setCandidate(root)} />
    </div>)}
    {close && manager.error && <p role="alert" className="text-destructive">{manager.error}</p>}
    <AlertDialog isOpen={confirm} onOpenChange={setConfirm}
      title={t('sources.confirmHide', { name: profile?.name ?? name })} description={t('sources.hideHelp')}
      cancelLabel={t('common.cancel')} actionLabel={t('sources.hide')} onAction={() => { setConfirm(false); void toggle(false) }} />
    <AlertDialog isOpen={candidate !== undefined} onOpenChange={open => { if (!open) setCandidate(undefined) }}
      title={t('sources.switch', { name })} description={[t('sources.switchHelp'), candidate ?? t('sources.reset')].join(' ')}
      cancelLabel={t('common.cancel')} actionLabel={t('sources.confirm')} onAction={() => {
        if (candidate !== undefined) void manager.changeSource({ action: 'setInstallationRoot', app, root: candidate })
        setCandidate(undefined)
      }} />
  </div>
}
