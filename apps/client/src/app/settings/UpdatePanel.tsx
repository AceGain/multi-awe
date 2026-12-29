import { useState } from 'react'
import { ChevronDown, Download, RefreshCw } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import { desktop } from '@/services/native'
import { getManagerStore } from '@/stores/manager'
import { hasUpdate, type UpdateStatus } from '@/stores/updates'
import { useTranslate } from '@/i18n'

// Render the headings and bullets used in the release feed as plain React text.
function ReleaseNotes({ notes }: { notes: string }) {
  const t = useTranslate()
  return <details className="group/notes">
    <summary className="flex cursor-pointer list-none items-center gap-1 text-sm text-(--color-text-info)">
      {t('updates.notes')}<ChevronDown size={14} className="group-open/notes:rotate-180" />
    </summary>
    <div className="grid gap-1 pt-2 text-sm leading-relaxed [overflow-wrap:anywhere]">
      {notes.split(/\r?\n/).map((line, index) => {
        const text = line.trim().replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1').replace(/\*\*|`/g, '')
        if (!text) return null
        if (/^#+ /.test(text)) return <strong key={index} className="mt-1">{text.replace(/^#+ /, '')}</strong>
        if (/^[-*] /.test(text)) return <p key={index} className="ps-4 -indent-4">• {text.slice(2)}</p>
        return <p key={index}>{text}</p>
      })}
    </div>
  </details>
}

export default function UpdatePanel({ status }: { status: UpdateStatus | null }) {
  const t = useTranslate()
  const [requested, setRequested] = useState(false)
  const [message, setMessage] = useState('')

  const { phase = 'unconfigured', version, notes, total, downloaded, detail } = status ?? {}
  const working = phase === 'checking' || phase === 'downloading' || phase === 'installing'
  const offer = hasUpdate(status)

  async function check() {
    setMessage('')
    try { await invoke('check_update') }
    catch (error) { setMessage(String(error)) }
  }

  async function apply() {
    if (!version) return
    setRequested(true)
    setMessage('')
    try {
      const active = () => Object.values(getManagerStore().busy).some(Boolean)
      if (active()) {
        setMessage(t('updates.finishWork'))
        return
      }
      const staged = phase === 'ready' || phase === 'installFailed'
      if (!staged && !await invoke<boolean>('download_update', { version })) return
      if (active()) {
        setMessage(t('updates.finishWork'))
        return
      }
      await invoke('install_update', { version })
    } catch (error) {
      setMessage(String(error))
    } finally {
      setRequested(false)
    }
  }

  return <div data-setting="updates" className="-mx-2 grid grid-cols-1 gap-3 border-b px-2 py-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="grid min-w-0 grow basis-64 gap-1">
        <p className="flex items-center gap-1.5 text-sm font-medium" aria-live="polite">
          {desktop ? t(`updates.phase.${phase}`, { version }) : t('workspace.browserPreview')}
          {working && <RefreshCw size={16} className="motion-safe:animate-spin" aria-hidden="true" />}
        </p>
        {phase !== 'unconfigured' && <p className="text-xs leading-5 text-muted-foreground">{t('about.updateSchedule')}</p>}
      </div>
      {offer ? <Button variant="primary" icon={<Download size={15} />} label={t('updates.apply')} isDisabled={requested}
        onClick={() => void apply()} />
        : phase !== 'unconfigured' && !working && <Button icon={<RefreshCw size={15} />} label={t('updates.check')} isDisabled={requested}
          onClick={() => void check()} />}
    </div>
    {phase === 'downloading' && <progress className="w-full" aria-label={t('updates.phase.downloading', { version })}
      max={total || undefined} value={total ? downloaded : undefined} />}
    {(message || detail) && <p className="break-words text-sm" role="status">{message || detail}</p>}
    {offer && notes && <ReleaseNotes notes={notes} />}
  </div>
}
