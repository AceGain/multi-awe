import { useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { useForm } from '@tanstack/react-form'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, RefreshCw } from 'lucide-react'
import { appLabels, ProfileAppSchema, SettingsSchema, type Settings } from '@multi-awe/shared'
import { Button } from '@astryxdesign/core/Button'
import { Field } from '@astryxdesign/core/Field'
import { TextInput } from '@astryxdesign/core/TextInput'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { fieldError } from '@/lib/field-error'
import { useManagerStore } from '@/stores/manager'
import { chooseDirectory } from '@/services/native'
import ProxyFields from './ProxyFields'
import SettingsRow from './SettingsRow'

export default function ManagerSettings({ settings }: { settings: Settings }) {
  const manager = useManagerStore()
  const [error, setError] = useState('')
  const form = useForm({
    defaultValues: settings,
    validators: { onSubmit: SettingsSchema },
    onSubmit: async ({ value }) => {
      setError('')
      try { await manager.saveSettings(value, 'caller') }
      catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    },
  })
  async function browse() {
    setError('')
    try {
      const directory = await chooseDirectory()
      if (directory) form.setFieldValue('defaultRoot', directory)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }

  return (
    <form className="grid min-w-0 gap-4" onSubmit={event => { event.preventDefault(); void form.handleSubmit() }}>
      <SettingsRow title="资料与网络">
        <div className="grid gap-4">
          <form.Field name="defaultRoot">{field => (
            <div className="flex items-end gap-2">
              <TextInput id="default-root" width="100%" label="默认资料根目录" value={field.state.value}
                description="新建实例使用默认目录和代理。助手的默认目录由资料根目录决定。"
                status={fieldError(field.state.meta.errors)} onChange={field.handleChange} />
              <Button isIconOnly label="选择默认资料目录" icon={<FolderOpen size={16} />} onClick={browse} />
            </div>
          )}</form.Field>
          <form.Field name="defaultProxy">{field => (
            <ProxyFields id="default-proxy" value={field.state.value} status={fieldError(field.state.meta.errors)}
              onChange={field.handleChange} />
          )}</form.Field>
        </div>
      </SettingsRow>
      <SettingsRow title="窗口行为">
        <form.Field name="closeBehavior">{field => (
          <Field label="关闭窗口时" isGroupLabel inputID="close-behavior"
            description="退出管理器后，运行中的独立实例仍可通过托盘打开。点击 MultiAWE 图标可恢复已隐藏的窗口。">
            <SegmentedControl id="close-behavior" label="关闭窗口时" value={field.state.value}
              onChange={value => { if (value === 'tray' || value === 'exit') field.handleChange(value) }}>
              <SegmentedControlItem value="tray" label="隐藏到托盘" />
              <SegmentedControlItem value="exit" label="退出管理器" />
            </SegmentedControl>
          </Field>
        )}</form.Field>
      </SettingsRow>
      <SettingsRow title="本机环境">
        <div className="grid gap-3">
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            {ProfileAppSchema.options.map(app => {
              const installation = manager.installations[app]
              return <div key={app} className="contents">
                <dt>{appLabels[app]}</dt>
                <dd className="min-w-0">
                  {installation ? (installation.version === 'unknown' ? '版本未知' : installation.version) : '未检测到'}
                  {installation && <p className="select-text break-all text-xs text-muted-foreground">{installation.path}</p>}
                </dd>
              </div>
            })}
            <dt>管理器数据</dt><dd className="select-text break-all">{manager.dataDir}</dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" label="重新检测" icon={<RefreshCw size={14} />} isDisabled={manager.loading} onClick={() => manager.load()} />
            <Button size="sm" label="打开配置目录" onClick={() => manager.openFolder('data')} />
            <Button size="sm" label="打开日志" onClick={() => manager.openFolder('logs')} />
            <Button size="sm" variant="ghost" label="退出管理器" onClick={() => invoke('exit_manager')} />
          </div>
        </div>
      </SettingsRow>
      {error && <Banner role="alert" status="error" title="操作未完成" description={error} />}
      <div className="flex justify-end">
        <Button size="sm" type="submit" variant="primary" label={manager.busy.settings ? '保存中…' : '保存设置'} isDisabled={!!manager.busy.settings} />
      </div>
    </form>
  )
}
