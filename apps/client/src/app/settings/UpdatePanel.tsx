import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { desktop } from '@/services/native'
import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { SettingsGroup } from '@/components/SettingsRow'
import { getManagerStore } from '@/stores/manager'
import { hasUpdate, useUpdateStore } from '@/stores/updates'
import { useTranslate } from '@/i18n'

const resources = [
  ['releases', 'settings.releases', 'releases'],
  ['guide', 'settings.guide', 'blob/main/docs/user-guide.md'],
  ['privacy', 'settings.privacy', 'blob/main/docs/privacy-policy.md'],
] as const

export default function UpdatePanel({ version }: { version: string }) {
  const t = useTranslate()
  const manager = getManagerStore()
  return <SettingsGroup title={t('settings.about')}>
    <VStack gap={2} data-setting="updates"><VersionDetails fallbackVersion={version} /></VStack>
    <HStack align="center" wrap="wrap" gap={2}>
      {resources.map(([id, label, path]) => <span key={id} data-setting={id}>
        <Button size="sm" variant="ghost" label={t(label)} endContent={<ArrowUpRight size={14} />} onClick={() => {
          if (desktop) void invoke('open_project_page', { page: id }).catch(manager.report)
          else window.open('https://github.com/AceGain/multi-awe/' + path, '_blank', 'noopener,noreferrer')
        }} />
      </span>)}
    </HStack>
  </SettingsGroup>
}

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

function VersionDetails({ fallbackVersion }: { fallbackVersion: string }) {
  const t = useTranslate()
  const { status } = useUpdateStore()
  const [requested, setRequested] = useState(false)
  const [message, setMessage] = useState('')

  const { phase, version, notes, currentVersion, total, downloaded, detail } = status ?? {
    phase: 'unconfigured', currentVersion: fallbackVersion, version: null, notes: null, total: null, downloaded: 0, detail: null,
  }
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

  return <>
    <HStack align="center" justify="between" wrap="wrap" gap={3}>
      <VStack gap={1} className="grow">
        <Text weight="semibold" className="tabular-nums">MultiAWE {currentVersion}</Text>
        <Text type="supporting" color="secondary" aria-live="polite">{t(`updates.phase.${phase}`, { version })}</Text>
      </VStack>
      {offer ? <Button size="sm" variant="primary" label={t('updates.apply')} isDisabled={requested} onClick={() => void apply()} />
        : phase !== 'unconfigured' && !working && <Button size="sm" label={t('updates.check')} isDisabled={requested} onClick={() => void check()} />}
    </HStack>
    {phase === 'downloading' && <progress className="w-full" aria-label={t('updates.phase.downloading', { version })}
      max={total || undefined} value={total ? downloaded : undefined} />}
    {(message || detail) && <p className="break-words text-sm" role="status">{message || detail}</p>}
    {offer && notes && <ReleaseNotes notes={notes} />}
  </>
}
