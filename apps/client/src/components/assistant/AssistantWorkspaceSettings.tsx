import { useEffect, useState, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { chooseDirectory } from '@/services/native'
import { PathField } from '../FormFields'
import SettingsRow from '../SettingsRow'
import { HStack } from '@astryxdesign/core/Stack'
import { useSettingsDraft } from '@/app/settings/SettingsDrafts'
import { useTranslate } from '@/i18n'

type WorkspaceSettings = { directory: string | null; defaultDirectory: string }
function errorMessage(reason: unknown) {
  return (reason as { message?: string } | null)?.message ?? String(reason)
}

export default function AssistantWorkspaceSettings() {
  const t = useTranslate()
  const [config, setConfig] = useState<WorkspaceSettings>()
  const [directory, setDirectory] = useState('')
  const [loading, setLoading] = useState(true)
  const [browsing, setBrowsing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const busy = loading || browsing || saving
  const dirty = !!config && directory !== (config.directory ?? config.defaultDirectory)
  useSettingsDraft(dirty, busy)
  const activeLoad = useRef(0)
  function accept(value: WorkspaceSettings) {
    setConfig(value)
    setDirectory(value.directory ?? value.defaultDirectory)
  }
  async function load() {
    const request = ++activeLoad.current
    setLoading(true)
    setError('')
    try {
      const next = await invoke<WorkspaceSettings>('assistant_workspace_settings')
      if (activeLoad.current === request) accept(next)
    } catch (cause) {
      if (activeLoad.current === request) setError(errorMessage(cause))
    } finally {
      if (activeLoad.current === request) setLoading(false)
    }
  }
  useEffect(() => { void load(); return () => { activeLoad.current++ } }, [])
  function change(value: string) {
    setDirectory(value)
    setError('')
    setNotice('')
  }
  async function browse() {
    setBrowsing(true)
    try {
      const chosen = await chooseDirectory()
      if (chosen) change(chosen)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBrowsing(false) }
  }
  async function save(value: string | null) {
    if (busy) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      accept(await invoke<WorkspaceSettings>('assistant_workspace_save', { directory: value }))
      setNotice(t('assistantSettings.workspaceSaved'))
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }

  return <SettingsRow target="workspace" title={t('settings.filesAndCommands')}>
    {config ? <form className="grid min-w-0 grid-cols-1 gap-3" onSubmit={event => { event.preventDefault(); if (dirty) void save(directory.trim() || null) }}>
      <PathField id="assistant-workspace-directory" label={t('settings.workspace')} value={directory} placeholder={config.defaultDirectory}
        description={t('assistantSettings.workspaceHelp')}
        status={error ? { type: 'error', message: error } : undefined} isDisabled={busy} onChange={change}
        browseLabel={t('assistantSettings.chooseWorkspace')} onBrowse={browse} />
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      {(dirty || config.directory) && <HStack wrap="wrap" gap={2} justify="end">
        {config.directory && <Button size="sm" variant="ghost" label={t('assistantSettings.resetWorkspace')} isDisabled={busy} onClick={() => save(null)} />}
        {dirty && <Button size="sm" label={t('settings.undo')} isDisabled={busy} onClick={() => change(config.directory ?? config.defaultDirectory)} />}
        {dirty && <Button size="sm" type="submit" variant="primary" label={saving ? t('common.saving') : t('assistantSettings.saveWorkspace')}
          isDisabled={busy || directory.trim() === (config.directory ?? config.defaultDirectory)} />}
      </HStack>}
    </form> : loading ? <p role="status">{t('assistantSettings.loadingWorkspace')}</p> :
      <Banner role="alert" collapsible={false} status="error" title={t('assistantSettings.workspaceFailed')} description={error}>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" label={t('settings.reload')} isDisabled={busy} onClick={load} />
          <Button size="sm" variant="ghost" label={t('assistantSettings.resetWorkspace')} isDisabled={busy} onClick={() => save(null)} />
        </div>
      </Banner>}
  </SettingsRow>
}
