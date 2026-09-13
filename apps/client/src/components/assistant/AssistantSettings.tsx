import { useEffect, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useLocation } from 'react-router'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import SettingsRow from '../SettingsRow'
import AssistantModelForm from './AssistantModelForm'
import AssistantWorkspaceSettings from './AssistantWorkspaceSettings'

export default function AssistantSettings() {
  const assistant = useAssistantStore()
  const settings = useSettingsDialogStore()
  const location = useLocation()
  const [editingProvider, setEditingProvider] = useState(false)
  const [providerBusy, setProviderBusy] = useState(false)
  const [editingSearch, setEditingSearch] = useState(false)
  const [tavilyKey, setTavilyKey] = useState('')
  const [savingKey, setSavingKey] = useState(false)
  const editableModel = desktop && !assistant.connecting && !assistant.connectionError && !assistant.busy ? assistant.model : undefined
  const canOpenAssistant = assistant.model?.configured && location.pathname !== '/assistant'

  useEffect(() => { void assistant.connect() }, [assistant.connect])
  useEffect(() => {
    if (editableModel && settings.providerEditorRequested) {
      setEditingProvider(true)
      settings.providerEditorRequested = false
    }
    if (!editableModel) {
      setEditingProvider(false)
      setProviderBusy(false)
      setEditingSearch(false)
      setTavilyKey('')
    }
  }, [editableModel, settings.providerEditorRequested, settings])
  function editSearch(open: boolean) {
    setEditingSearch(open)
    if (!open) setTavilyKey('')
  }
  async function saveKey(value: string) {
    if (savingKey) return
    setSavingKey(true)
    try {
      await assistant.syncTavilyKey(value.trim())
      if (!assistant.tavilyError) editSearch(false)
    } finally { setSavingKey(false) }
  }
  const providerError = assistant.connectionError || assistant.providerRestoreError

  return (
    <div className="grid min-w-0 gap-4">
      {desktop && <AssistantWorkspaceSettings />}
      <SettingsRow title="AI 供应商" editing={editingProvider} onEditingChange={setEditingProvider}
        editLabel={assistant.model?.configured || assistant.savedProfile ? '编辑' : '配置'} editDisabled={providerBusy}
        summary={!desktop ? <p>请在桌面应用中配置 AI 供应商</p> : assistant.connecting ?
          <p role="status" className="flex items-center gap-2"><LoaderCircle size={16} className="animate-spin" />正在连接助手服务…</p> :
          providerError ? <div role="alert"><p className="text-destructive">{assistant.connectionError ? '无法连接助手服务' : '无法恢复 AI 供应商配置'}</p><p>{providerError}</p></div> :
          assistant.busy ? <p>完成或取消当前对话后可编辑供应商配置。</p> :
          <p className="select-text">{assistant.model?.configured ? assistant.model.model : '尚未启用模型'}</p>}
        actions={providerError ? <Button size="sm" variant="ghost" label={assistant.connectionError ? '重新连接' : '重新读取'}
          onClick={() => assistant.connect(true)} /> : canOpenAssistant &&
          <Button size="sm" variant="ghost" href="#/assistant" label="打开助手" endContent={<ArrowRight size={14} />}
            onClick={() => { settings.open = false }} />}
        editor={editableModel && <Card padding={3}>
          <AssistantModelForm settings={editableModel} onBusy={setProviderBusy} onClose={() => setEditingProvider(false)} />
        </Card>}
      />
      {editableModel && <SettingsRow title="网页搜索" editing={editingSearch} onEditingChange={editSearch} editDisabled={savingKey}
        summary={<>
          <p>{assistant.tavilyConfigured ? '已配置 Tavily API 密钥' : '尚未配置 Tavily API 密钥'}</p>
          {!editingSearch && assistant.tavilyError && <p role="alert">{assistant.tavilyError}</p>}
        </>}
        editor={<form className="grid gap-2" onSubmit={event => { event.preventDefault(); void saveKey(tavilyKey) }}>
          <TextInput id="tavily-search-key" label="Tavily API 密钥" type="password" autoComplete="off" {...{ maxLength: 2048 }}
            value={tavilyKey} placeholder={assistant.tavilyConfigured ? '已配置，可输入新密钥' : '输入 Tavily API 密钥'}
            isDisabled={savingKey} onChange={setTavilyKey}
            status={assistant.tavilyError ? { type: 'error', message: assistant.tavilyError } : undefined} />
          <div className="flex flex-wrap justify-end gap-2">
            {assistant.tavilyKeySaved && <Button variant="ghost" label="清除已保存密钥" isDisabled={savingKey} onClick={() => saveKey('')} />}
            <Button type="submit" label="保存密钥" isDisabled={savingKey || !tavilyKey.trim()} />
          </div>
        </form>}
      />}
    </div>
  )
}
