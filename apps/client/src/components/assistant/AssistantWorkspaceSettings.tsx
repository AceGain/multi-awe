import { useEffect, useState, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { chooseDirectory } from '@/services/native'
import DirectoryField from '../DirectoryField'
import SettingsRow from '../SettingsRow'

type WorkspaceSettings = { directory: string | null; defaultDirectory: string }
function errorMessage(reason: unknown) {
  return (reason as { message?: string } | null)?.message ?? String(reason)
}

export default function AssistantWorkspaceSettings() {
  const [config, setConfig] = useState<WorkspaceSettings>()
  const [directory, setDirectory] = useState('')
  const [loading, setLoading] = useState(true)
  const [browsing, setBrowsing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const busy = loading || browsing || saving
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
      setNotice('助手目录已保存，重启 MultiAWE 后生效。')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }

  return <SettingsRow title="数据">
    {config ? <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); void save(directory.trim() || null) }}>
      <DirectoryField id="assistant-workspace-directory" label="助手目录" value={directory} placeholder={config.defaultDirectory}
        description="助手默认在此处理文件和运行命令。留空时使用与资料根目录同级的 Agent 目录。"
        status={error ? { type: 'error', message: error } : undefined} isDisabled={busy} onChange={change}
        browseLabel="选择助手目录" onBrowse={browse} />
      {notice && <p role="status" className="text-sm text-success">{notice}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" label="恢复默认" isDisabled={busy || !config.directory} onClick={() => save(null)} />
        <Button size="sm" type="submit" variant="primary" label={saving ? '保存中…' : '保存目录'}
          isDisabled={busy || directory.trim() === (config.directory ?? config.defaultDirectory)} />
      </div>
    </form> : loading ? <p role="status">正在读取助手目录…</p> :
      <Banner role="alert" collapsible={false} status="error" title="无法读取助手目录" description={error}>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" label="重新读取" isDisabled={busy} onClick={load} />
          <Button size="sm" variant="ghost" label="恢复默认" isDisabled={busy} onClick={() => save(null)} />
        </div>
      </Banner>}
  </SettingsRow>
}
