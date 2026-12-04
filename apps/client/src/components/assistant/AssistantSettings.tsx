import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import SettingsRow from '../SettingsRow'
import AssistantModelForm from './AssistantModelForm'
import AssistantWorkspaceSettings from './AssistantWorkspaceSettings'
import { useTranslate } from '@/i18n'

function WebSearchSettings() {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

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

  return <SettingsRow title={t('settings.webSearch')}>
    <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); if (key.trim()) void save(key.trim()) }}>
      <TextInput id="tavily-search-key" label={t('settings.searchWeb')} type="password" autoComplete="off" {...{ maxLength: 2048 }}
        width="100%" value={key} onChange={setKey} isDisabled={loading || saving}
        description={loading ? t('model.reading') : assistant.tavilyConfigured ? t('assistantSettings.tavilyConfigured') : t('assistantSettings.tavilyMissing')}
        placeholder={assistant.tavilyConfigured ? t('assistantSettings.replaceKey') : t('assistantSettings.enterTavilyKey')}
        status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined} />
      <div className="flex flex-wrap justify-end gap-2">
        {assistant.tavilyKeySaved && <Button size="sm" variant="ghost" label={t('assistantSettings.clearKey')} isDisabled={loading || saving} onClick={() => save('')} />}
        <Button type="submit" size="sm" variant="primary" label={t('assistantSettings.saveKey')} isDisabled={loading || saving || !key.trim()} />
      </div>
    </form>
  </SettingsRow>
}

export default function AssistantSettings() {
  const t = useTranslate()
  const location = useLocation()
  const navigate = useNavigate()
  const [providerInput, setProviderInput] = useState<HTMLInputElement | null>(null)
  const focusProvider = new URLSearchParams(location.search).get('focus') === 'provider'

  useEffect(() => {
    if (!focusProvider || (desktop && !providerInput)) return
    providerInput?.focus()
    const { pathname, search, hash, state } = location
    const query = new URLSearchParams(search)
    query.delete('focus')
    void navigate({ pathname, search: query.toString(), hash }, { replace: true, state })
  }, [focusProvider, location, navigate, providerInput])

  if (!desktop) return <p>{t('assistantSettings.desktopRequired')}</p>
  return (
    <div className="grid min-w-0 gap-4">
      <AssistantWorkspaceSettings />
      <AssistantModelForm providerInputRef={focusProvider ? setProviderInput : undefined} />
      <WebSearchSettings />
    </div>
  )
}
