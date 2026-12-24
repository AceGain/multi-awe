import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { SettingsGroup, SettingsItem } from '@/components/SettingsRow'
import { useTranslate } from '@/i18n'
import { getManagerStore } from '@/stores/manager'
import { cliExamples, cliItems } from './panels'

type PathKey = typeof cliItems[number]['key']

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
  return <>
    <SettingsGroup title={t('cli.locations')}>
      {cliItems.map(({ id, key, label, icon: Icon, description }) =>
        <SettingsItem key={id} target={id} icon={<Icon size={18} />} label={t(label)}
          description={<Text type="supporting" color="secondary" className="select-text break-all">{paths[key]}</Text>}
          end={<Button size="sm" label={t(copied === id ? 'cli.copied' : description)} onClick={() => void copy(id, paths[key])} />} />)}
    </SettingsGroup>
    <SettingsGroup title={t('cli.usage')}>
      {cliExamples.map(({ id, label, description, help }) => {
        const isCommand = id === 'cli-command'
        const example = isCommand ? command : t('cli.prompt')
        return <VStack key={id} gap={2} data-setting={id}>
          <Text weight="medium">{t(label)}</Text>
          <Text color="secondary">{t(help)}</Text>
          <HStack align="center" gap={2} padding={2} paddingInlineStart={3} className="rounded-md bg-muted">
            <Text type={isCommand ? 'code' : 'body'} className="min-w-0 flex-1 select-text wrap-anywhere">{example}</Text>
            <Button size="sm" variant="ghost" label={t(copied === id ? 'cli.copied' : description)} onClick={() => void copy(id, example)} />
          </HStack>
        </VStack>
      })}
    </SettingsGroup>
  </>
}
