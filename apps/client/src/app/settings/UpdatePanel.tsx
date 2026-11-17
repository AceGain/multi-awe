import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import SettingsRow from '@/components/SettingsRow'
import { useLeaveSettings } from '@/lib/settings-navigation'
import { getManagerStore } from '@/stores/manager'
import { useUpdateStore } from '@/stores/updates'
import { useTranslate } from '@/i18n'

export default function UpdatePanel() {
  const t = useTranslate()
  const leaveSettings = useLeaveSettings()
  const { status } = useUpdateStore()
  const [requested, setRequested] = useState(false)
  const [message, setMessage] = useState('')
  if (!status) return null

  const { phase, version, notes, currentVersion, total, downloaded, detail } = status
  const working = phase === 'checking' || phase === 'downloading' || phase === 'installing'
  const offer = phase === 'available' || phase === 'ready' || phase === 'downloadFailed' || phase === 'installFailed'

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
      const { getAssistantStore } = await import('@/stores/assistant')
      const active = () => {
        const { generating, stopping, uploading, profilesSaving } = getAssistantStore()
        return Object.values(getManagerStore().busy).some(Boolean) || generating || stopping || uploading || profilesSaving
      }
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

  return <SettingsRow title={t('updates.title')}>
    <p className="text-sm tabular-nums">{t('updates.version', { version: currentVersion })}</p>
    <p className="text-sm text-muted-foreground" aria-live="polite">{t(`updates.phase.${phase}`, { version })}</p>
    {phase === 'downloading' && <progress className="w-full" aria-label={t('updates.phase.downloading', { version })}
      max={total || undefined} value={total ? downloaded : undefined} />}
    {offer && notes && <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm">{notes}</p>}
    {(message || detail) && <p className="break-words text-sm" role="status">{message || detail}</p>}
    {phase !== 'unconfigured' && <div className="flex flex-wrap gap-2">
      <Button size="sm" label={t('updates.check')} isDisabled={working || requested} onClick={() => void check()} />
      {offer && <>
        <Button size="sm" variant="primary" label={t('updates.apply')} isDisabled={requested} onClick={() => void apply()} />
        <Button size="sm" variant="ghost" label={t('updates.later')} isDisabled={requested}
          onClick={leaveSettings} />
      </>}
    </div>}
  </SettingsRow>
}
