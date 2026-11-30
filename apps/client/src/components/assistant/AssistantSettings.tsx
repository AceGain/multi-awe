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

function WebSearchSettings() {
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

  return <SettingsRow title="网页搜索">
    <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); if (key.trim()) void save(key.trim()) }}>
      <TextInput id="tavily-search-key" label="Tavily API 密钥" type="password" autoComplete="off" {...{ maxLength: 2048 }}
        width="100%" value={key} onChange={setKey} isDisabled={saving}
        description={assistant.tavilyConfigured ? '已配置 Tavily API 密钥' : '尚未配置 Tavily API 密钥'}
        placeholder={assistant.tavilyConfigured ? '输入新密钥' : '输入 Tavily API 密钥'}
        status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined} />
      <div className="flex flex-wrap justify-end gap-2">
        {assistant.tavilyKeySaved && <Button size="sm" variant="ghost" label="清除已保存密钥" isDisabled={saving} onClick={() => save('')} />}
        <Button type="submit" size="sm" variant="primary" label="保存密钥" isDisabled={saving || !key.trim()} />
      </div>
    </form>
  </SettingsRow>
}

export default function AssistantSettings() {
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

  if (!desktop) return <p>请在桌面应用中配置 AI 供应商</p>
  return (
    <div className="grid min-w-0 gap-4">
      <AssistantWorkspaceSettings />
      <SettingsRow title="AI 供应商">
        {assistant.connecting && <p role="status" className="flex items-center gap-2 text-sm">
          <LoaderCircle size={16} className="animate-spin" />正在连接助手服务…
        </p>}
        {providerError && <Banner role="alert" collapsible={false} status="error"
          title={assistant.connectionError ? '无法连接助手服务' : '无法恢复 AI 供应商配置'} description={providerError}>
          <Button size="sm" label={assistant.connectionError ? '重新连接' : '重新读取'}
            onClick={() => assistant.connect(true)} />
        </Banner>}
        {!assistant.connecting && !providerError && <div className="flex flex-wrap items-center justify-between gap-2">
          {assistant.model?.configured
            ? <dl className="flex min-w-0 flex-wrap gap-x-4 text-sm">
                <dt>当前模型</dt><dd className="select-text wrap-anywhere">{assistant.model.model}</dd>
              </dl>
            : <p className="text-sm text-muted-foreground">尚未启用模型</p>}
          {assistant.model?.configured && location.pathname !== '/assistant' &&
            <Button size="sm" variant="ghost" href="#/assistant" label="打开助手" endContent={<ArrowRight size={14} />}
              onClick={() => { settings.open = false }} />}
        </div>}
        {assistant.busy && <p role="status" className="text-sm">完成或取消当前对话后可编辑供应商配置。</p>}
        {model && <AssistantModelForm settings={model}
          providerInputRef={settings.providerEditorRequested && !assistant.busy ? focusProvider : undefined} />}
      </SettingsRow>
      {model && !assistant.busy && <WebSearchSettings />}
    </div>
  )
}
