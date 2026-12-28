import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { SettingsGroup, SettingsItem } from '@/components/SettingsRow'
import { useTranslate } from '@/i18n'
import { getManagerStore } from '@/stores/manager'
import { integrations } from './panels'

type PathKey = typeof integrations[number]['path']['key']

export default function CliPanel() {
  const t = useTranslate()
  const [paths, setPaths] = useState<Record<PathKey, string>>()
  const [failed, setFailed] = useState(false)
  const [copied, setCopied] = useState<string>()

  function loadPaths() {
    setFailed(false)
    void invoke<Record<PathKey, string>>('cli_paths').then(setPaths).catch(reason => {
      setFailed(true)
      getManagerStore().report(reason)
    })
  }
  useEffect(loadPaths, [])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [copied])

  async function copy(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(id)
    } catch (reason) { getManagerStore().report(reason) }
  }

  if (failed) return <Button size="sm" label={t('common.retry')} onClick={loadPaths} />
  if (!paths) return <Text role="status">{t('common.loading')}</Text>
  // PowerShell treats both straight and curly apostrophes as quote delimiters.
  const command = `& '${paths.path.replace(/['‘’‚‛]/g, quote => quote + quote)}' instance list`
  return integrations.map(({ title, path, example }) => {
    const Icon = path.icon
    const location = paths[path.key]
    const isCommand = example.id === 'cli-command'
    const value = isCommand ? command : t('cli.prompt')
    return <SettingsGroup key={title} title={title} framed>
      <SettingsItem target={path.id} icon={<Icon size={18} />} label={t(path.label)}
        description={<Text type="supporting" color="secondary" className="select-text break-all">{location}</Text>}
        end={<Button size="sm" label={t(copied === path.id ? 'cli.copied' : path.description)} onClick={() => void copy(path.id, location)} />} />
      <VStack gap={2} data-setting={example.id}>
        <Text weight="medium">{t(example.label)}</Text>
        <Text color="secondary">{t(example.help)}</Text>
        <HStack align="center" gap={2} padding={2} paddingInlineStart={3} className="rounded-md bg-muted">
          <Text type={isCommand ? 'code' : 'body'} className="min-w-0 flex-1 select-text wrap-anywhere">{value}</Text>
          <Button size="sm" variant="ghost" label={t(copied === example.id ? 'cli.copied' : example.description)} onClick={() => void copy(example.id, value)} />
        </HStack>
      </VStack>
    </SettingsGroup>
  })
}
