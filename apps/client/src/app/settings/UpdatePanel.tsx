import appIcon from '../../../../desktop/src-tauri/icons/32x32.png'
import { ArrowUpRight } from 'lucide-react'
import { desktop } from '@/services/native'
import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import SettingsRow from '@/components/SettingsRow'
import { useLeaveSettings } from '@/lib/settings-navigation'
import { getManagerStore } from '@/stores/manager'
import { useUpdateStore } from '@/stores/updates'
import { useTranslate } from '@/i18n'

const resources = [
  ['releases', 'settings.releases', 'releases'],
  ['guide', 'settings.guide', 'blob/main/docs/user-guide.md'],
  ['privacy', 'settings.privacy', 'blob/main/docs/privacy-policy.md'],
] as const

export default function UpdatePanel() {
  const t = useTranslate()
  const manager = getManagerStore()
  const [copied, setCopied] = useState('')
  async function copyPath(key: 'path' | 'skill') {
    try {
      const paths = await invoke<Record<string, string>>('cli_paths')
      await navigator.clipboard.writeText(paths[key])
      setCopied(key)
      setTimeout(() => setCopied(''), 1800)
    } catch (reason) { manager.report(reason) }
  }
  return <>
    <SettingsRow target="updates" title={t('updates.title')}><VersionDetails /></SettingsRow>
    {desktop && <SettingsRow title={t('cli.tools')}>
      <HStack gap={2} wrap="wrap">
        {(['path', 'skill'] as const).map(key => <Button key={key} size="sm"
          label={t(copied === key ? 'cli.copied' : key === 'path' ? 'cli.path' : 'cli.skill')} onClick={() => void copyPath(key)} />)}
      </HStack>
    </SettingsRow>}
    <SettingsRow title={t('settings.resources')}>
      {resources.map(([id, label, path]) => <HStack key={id} data-setting={id} align="center" justify="between" gap={2}>
        <Button size="sm" variant="ghost" label={t(label)} icon={<ArrowUpRight size={16} />} onClick={() => {
          if (desktop) void invoke('open_project_page', { page: id }).catch(manager.report)
          else window.open('https://github.com/AceGain/multi-awe/' + path, '_blank', 'noopener,noreferrer')
        }} />
      </HStack>)}
    </SettingsRow>
  </>
}

function VersionDetails() {
  const t = useTranslate()
  const leaveSettings = useLeaveSettings()
  const { status } = useUpdateStore()
  const [requested, setRequested] = useState(false)
  const [message, setMessage] = useState('')
  if (!status) return <Text color="secondary">{t('updates.phase.unconfigured')}</Text>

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
      <img src={appIcon} width={32} height={32} alt="MultiAWE" />
      <VStack gap={1} className="grow">
        <Text weight="semibold" className="tabular-nums">{t('updates.version', { version: currentVersion })}</Text>
        <Text type="supporting" color="secondary" aria-live="polite">{t(`updates.phase.${phase}`, { version })}</Text>
      </VStack>
      {phase !== 'unconfigured' && <Button size="sm" label={t('updates.check')} isDisabled={working || requested} onClick={() => void check()} />}
    </HStack>
    {phase === 'downloading' && <progress className="w-full" aria-label={t('updates.phase.downloading', { version })}
      max={total || undefined} value={total ? downloaded : undefined} />}
    {offer && notes && <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm">{notes}</p>}
    {(message || detail) && <p className="break-words text-sm" role="status">{message || detail}</p>}
    {offer && <HStack wrap="wrap" gap={2}>
      <Button size="sm" variant="primary" label={t('updates.apply')} isDisabled={requested} onClick={() => void apply()} />
      <Button size="sm" variant="ghost" label={t('updates.later')} isDisabled={requested} onClick={leaveSettings} />
    </HStack>}
  </>
}
