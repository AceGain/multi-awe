import { useEffect, useState } from 'react'
import { useSettingsDraft } from '@/app/settings/SettingsDrafts'
import { Globe } from 'lucide-react'
import { Text } from '@astryxdesign/core/Text'
import { SettingsDisclosure, SettingsGroup } from '../SettingsRow'
import { Button } from '@astryxdesign/core/Button'
import { FormTextField } from '../FormFields'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import AssistantModelForm from './AssistantModelForm'
import AssistantWorkspaceSettings from './AssistantWorkspaceSettings'
import { useTranslate } from '@/i18n'

function WebSearchSettings() {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

  useSettingsDraft(!!key, saving)
  useEffect(() => {
    void assistant.loadTavilySettings().finally(() => setLoading(false))
  }, [assistant])

  async function save(value: string) {
    if (loading || saving) return
    setSaving(true)
    try {
      await assistant.loadTavilySettings(value)
      if (!assistant.tavilyError) setKey('')
    } finally { setSaving(false) }
  }

  return <SettingsDisclosure icon={<Globe size={18} />} label={t('settings.webSearch')}
    description={loading ? t('model.reading') : t(assistant.tavilyConfigured ? 'assistantSettings.tavilyConfigured' : 'assistantSettings.tavilyMissing')}
    status={key && <Text type="supporting" color="secondary">{t('settings.unsaved')}</Text>}>
    <form data-setting="web" className="grid min-w-0 grid-cols-1 gap-3" onSubmit={event => { event.preventDefault(); if (key.trim()) void save(key.trim()) }}>
      <FormTextField id="tavily-search-key" label={t('settings.searchWeb')} type="password" autoComplete="off" {...{ maxLength: 2048 }}
        value={key} onChange={setKey} isDisabled={loading || saving}
        placeholder={assistant.tavilyConfigured ? t('assistantSettings.replaceKey') : t('assistantSettings.enterTavilyKey')}
        status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined}
        action={<Button type="submit" size="sm" variant="primary" label={t('assistantSettings.saveKey')} isDisabled={loading || saving || !key.trim()} />} />
      {assistant.tavilyKeySaved && <Button size="sm" className="justify-self-end" variant="ghost" label={t('assistantSettings.clearKey')}
        isDisabled={loading || saving} onClick={() => save('')} />}
    </form>
  </SettingsDisclosure>
}

export default function AssistantSettings() {
  const t = useTranslate()
  if (!desktop) return <Text>{t('assistantSettings.desktopRequired')}</Text>
  return <>
    <SettingsGroup title={t('settings.modelTools')}>
      <AssistantModelForm />
      <WebSearchSettings />
    </SettingsGroup>
    <AssistantWorkspaceSettings />
  </>
}
