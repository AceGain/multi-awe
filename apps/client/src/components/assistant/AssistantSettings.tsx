import { useEffect, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useLocation } from 'react-router'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import SettingsRow from '../SettingsRow'
import AssistantModelForm from './AssistantModelForm'
import AssistantWorkspaceSettings from './AssistantWorkspaceSettings'
import { useTranslate } from '@/i18n'

function WebSearchSettings() {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)

  async function save(value: string) {
    if (saving) return
    setSaving(true)
    try {
      await assistant.syncTavilyKey(value)
      if (!assistant.tavilyError) setKey('')
    } finally { setSaving(false) }
  }

  return <SettingsRow title={t('settings.webSearch')}>
    <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); if (key.trim()) void save(key.trim()) }}>
      <TextInput id="tavily-search-key" label={t('settings.searchWeb')} type="password" autoComplete="off" {...{ maxLength: 2048 }}
        width="100%" value={key} onChange={setKey} isDisabled={saving}
        description={assistant.tavilyConfigured ? t('assistantSettings.tavilyConfigured') : t('assistantSettings.tavilyMissing')}
        placeholder={assistant.tavilyConfigured ? t('assistantSettings.replaceKey') : t('assistantSettings.enterTavilyKey')}
        status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined} />
      <div className="flex flex-wrap justify-end gap-2">
        {assistant.tavilyKeySaved && <Button size="sm" variant="ghost" label={t('assistantSettings.clearKey')} isDisabled={saving} onClick={() => save('')} />}
        <Button type="submit" size="sm" variant="primary" label={t('assistantSettings.saveKey')} isDisabled={saving || !key.trim()} />
      </div>
    </form>
  </SettingsRow>
}

export default function AssistantSettings() {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const settings = useSettingsDialogStore()
  const location = useLocation()
  const providerError = assistant.connectionError || assistant.providerRestoreError
  const model = !assistant.connecting && !assistant.connectionError ? assistant.model : undefined

  useEffect(() => { void assistant.connect() }, [assistant.connect])
  function focusProvider(input: HTMLInputElement | null) {
    if (input && settings.providerEditorRequested) {
      input.focus()
      settings.providerEditorRequested = false
    }
  }

  if (!desktop) return <p>{t('assistantSettings.desktopRequired')}</p>
  return (
    <div className="grid min-w-0 gap-4">
      <AssistantWorkspaceSettings />
      <SettingsRow title={t('settings.providers')}>
        {assistant.connecting && <p role="status" className="flex items-center gap-2 text-sm">
          <LoaderCircle size={16} className="animate-spin" />{t('assistantSettings.connecting')}
        </p>}
        {providerError && <Banner role="alert" collapsible={false} status="error"
          title={assistant.connectionError ? t('assistantSettings.connectionFailed') : t('assistantSettings.restoreProviderFailed')} description={providerError}>
          <Button size="sm" label={assistant.connectionError ? t('assistantSettings.reconnect') : t('settings.reload')}
            onClick={() => assistant.connect(true)} />
        </Banner>}
        {!assistant.connecting && !providerError && <div className="flex flex-wrap items-center justify-between gap-2">
          {assistant.model?.configured
            ? <dl className="flex min-w-0 flex-wrap gap-x-4 text-sm">
                <dt>{t('assistantSettings.currentModel')}</dt><dd className="select-text wrap-anywhere">{assistant.model.model}</dd>
              </dl>
            : <p className="text-sm text-muted-foreground">{t('assistantSettings.noActiveModel')}</p>}
          {assistant.model?.configured && location.pathname !== '/assistant' &&
            <Button size="sm" variant="ghost" href="#/assistant" label={t('assistantSettings.openAssistant')} endContent={<ArrowRight size={14} />}
              onClick={() => { settings.open = false }} />}
        </div>}
        {assistant.busy && <p role="status" className="text-sm">{t('assistantSettings.finishChatFirst')}</p>}
        {model && <AssistantModelForm settings={model}
          providerInputRef={settings.providerEditorRequested && !assistant.busy ? focusProvider : undefined} />}
      </SettingsRow>
      {model && !assistant.busy && <WebSearchSettings />}
    </div>
  )
}
