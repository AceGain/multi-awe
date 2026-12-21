import { useEffect, useState } from 'react'
import { useSettingsDraft } from '@/app/settings/SettingsDrafts'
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

  return <details className="rounded-lg border p-4">
    <summary className="cursor-pointer text-sm font-semibold">
      {t('settings.webSearch')}
      <span className="ms-3 font-normal text-muted-foreground">
        {key ? t('settings.unsaved') : loading ? t('model.reading') : assistant.tavilyConfigured ? t('assistantSettings.tavilyConfigured') : t('assistantSettings.tavilyMissing')}
      </span>
    </summary>
    <form data-setting="web" className="mt-4 grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); if (key.trim()) void save(key.trim()) }}>
      <FormTextField id="tavily-search-key" label={t('settings.searchWeb')} type="password" autoComplete="off" {...{ maxLength: 2048 }}
        value={key} onChange={setKey} isDisabled={loading || saving}
        placeholder={assistant.tavilyConfigured ? t('assistantSettings.replaceKey') : t('assistantSettings.enterTavilyKey')}
        status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined} />
      <div className="flex flex-wrap justify-end gap-2">
        {assistant.tavilyKeySaved && <Button size="sm" variant="ghost" label={t('assistantSettings.clearKey')} isDisabled={loading || saving} onClick={() => save('')} />}
        <Button type="submit" size="sm" variant="primary" label={t('assistantSettings.saveKey')} isDisabled={loading || saving || !key.trim()} />
      </div>
    </form>
  </details>
}

export default function AssistantSettings() {
  const t = useTranslate()
  if (!desktop) return <p>{t('assistantSettings.desktopRequired')}</p>
  return (
    <div className="grid min-w-0 gap-4">
      <AssistantModelForm />
      <WebSearchSettings />
      <AssistantWorkspaceSettings />
    </div>
  )
}
