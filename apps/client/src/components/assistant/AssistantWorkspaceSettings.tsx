import { useEffect, useState, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen } from 'lucide-react'
import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import { chooseDirectory } from '@/services/native'
import SettingsRow from '../SettingsRow'

type WorkspaceSettings = { directory: string | null; defaultDirectory: string }
function errorMessage(reason: unknown) {
  return (reason as { message?: string } | null)?.message ?? String(reason)
}

export default function AssistantWorkspaceSettings() {
  const [config, setConfig] = useState<WorkspaceSettings>()
  const [directory, setDirectory] = useState('')
  const [editing, setEditing] = useState(false)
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
  function edit(open: boolean) {
    if (!config || busy) return
    setDirectory(config.directory ?? config.defaultDirectory)
    setError('')
    if (open) setNotice('')
    setEditing(open)
  }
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
      setEditing(false)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }

  return <SettingsRow title="助手目录" editing={editing} onEditingChange={edit} editDisabled={busy}
    summary={<>
      {config ? <p className="select-text">{config.directory ?? config.defaultDirectory}</p> :
        loading ? <p role="status">正在读取助手目录…</p> : error && <p role="alert">{error}</p>}
      {notice && <p role="status" className="mt-1 text-success">{notice}</p>}
    </>}
    actions={!config && !loading && <>
      <Button size="sm" variant="ghost" label="重新读取" isDisabled={busy} onClick={load} />
      <Button size="sm" variant="ghost" label="恢复默认" isDisabled={busy} onClick={() => save(null)} />
    </>}
    editor={config && <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void save(directory.trim() || null) }}>
      <div className="flex items-end gap-2">
        <TextInput label="助手目录" width="100%" value={directory} placeholder={config.defaultDirectory}
          description="文件工具在此解析相对路径，命令默认在此运行。留空使用默认目录。"
          status={error ? { type: 'error', message: error } : undefined} isDisabled={busy} onChange={change} />
        <Button isIconOnly label="选择助手目录" icon={<FolderOpen size={16} />} isDisabled={busy} onClick={browse} />
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" label="恢复默认" isDisabled={busy || !config.directory} onClick={() => save(null)} />
        <Button type="submit" label={saving ? '保存中…' : '保存目录'}
          isDisabled={busy || directory.trim() === (config.directory ?? config.defaultDirectory)} />
      </div>
    </form>}
  />
}
