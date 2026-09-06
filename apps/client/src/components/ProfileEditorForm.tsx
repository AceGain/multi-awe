import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Button } from '@astryxdesign/core/Button'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Field } from '@astryxdesign/core/Field'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import { FolderOpen } from 'lucide-react'
import { ProfileInputSchema, type ProfileInput, type ProxyConfig, type Request } from '@multi-awe/shared'
import { native } from '@/services/native'

type EditorSource = ProfileInput['source'] | 'migration'
type ImportRequest = Extract<Request, { action: 'importInstance' }>
export type ProfileEditorProps = {
  defaults: ProfileInput
  editing: boolean
  saving: boolean
  defaultRoot: string
  close: () => void
  save: (value: ProfileInput, launch: boolean) => Promise<void>
  importProfile: (request: ImportRequest, launch: boolean) => Promise<void>
  browseRoot: () => Promise<string | null>
}

function fieldError(errors: readonly (string | { message?: string } | undefined)[]) {
  const messages = errors.map(error => typeof error === 'string' ? error : error?.message).filter(Boolean)
  return messages.length ? { type: 'error' as const, message: [...new Set(messages)].join('；') } : undefined
}

function ProxyEditor({ value, onChange, status }: {
  value: ProxyConfig
  onChange: (value: ProxyConfig) => void
  status: ReturnType<typeof fieldError>
}) {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState('')
  function update(next: ProxyConfig) {
    setResult('')
    onChange(next)
  }
  async function checkProxy() {
    setChecking(true)
    try {
      const data = await native<{ message: string; address: string | null }>({ action: 'checkProxy', proxy: value })
      setResult(data.address ? data.address + ' · ' + data.message : data.message)
    } catch (reason) {
      setResult(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setChecking(false)
    }
  }
  return (
    <Field label="网络代理" inputID="proxy" isGroupLabel
      labelTooltip="启动时应用到桌面网络和 Codex。代理变更下次启动生效。">
      <div className="flex flex-col items-start gap-2">
        <SegmentedControl id="proxy" label="网络代理" value={value.mode}
          onChange={mode => update({ ...value, mode: mode as ProxyConfig['mode'] })}>
          <SegmentedControlItem value="system" label="跟随系统" />
          <SegmentedControlItem value="manual" label="手动指定" />
          <SegmentedControlItem value="direct" label="直连" />
        </SegmentedControl>
        {value.mode === 'manual' && (
          <TextInput id="proxy-url" label="HTTP 代理地址" isLabelHidden width="100%"
            placeholder="http://127.0.0.1:7890" value={value.url} status={status}
            onChange={url => update({ ...value, url })} />
        )}
        <Button size="sm" label={checking ? '检查中…' : '检查代理'} isDisabled={checking} onClick={checkProxy} />
        {result && <p role="status">{result}</p>}
      </div>
    </Field>
  )
}

export default function ProfileEditorForm({ defaults, editing, saving, defaultRoot, close, save, importProfile, browseRoot }: ProfileEditorProps) {
  const [source, setSource] = useState<EditorSource>(defaults.source)
  const [launchAfter, setLaunchAfter] = useState(!editing)
  const [importLogin, setImportLogin] = useState(false)
  const [importInstance, setImportInstance] = useState(false)
  const [path, setPath] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const busy = saving || pending
  const importing = source === 'migration'
  const importSelectionValid = importLogin || importInstance

  const form = useForm({
    defaultValues: defaults,
    validators: { onSubmit: ProfileInputSchema },
    onSubmit: async ({ value }) => {
      if (submitting.current || saving) return
      setError('')
      if (importing) {
        if (!path.trim()) {
          setError('请选择迁移包文件。')
          return
        }
        if (!importSelectionValid) {
          setError('请至少选择一种导入类型。')
          return
        }
        const length = [...password].length
        if (length < 6 || length > 1024) {
          setError('迁移包密码须为 6 到 1024 个字符。')
          return
        }
      }
      submitting.current = true
      setPending(true)
      try {
        if (importing) {
          await importProfile({
            action: 'importInstance', path: path.trim(), root: value.root, name: value.name,
            note: value.note || undefined, color: value.color !== defaults.color ? value.color : undefined,
            proxy: value.proxy, password, scope: importInstance ? 'package' : 'login',
          }, launchAfter)
        } else {
          await save(value, launchAfter)
        }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : (importing ? '导入未完成，请重试。' : '保存未完成，请重试。'))
      } finally {
        if (importing) setPassword('')
        submitting.current = false
        setPending(false)
      }
    },
  })

  function selectSource(next: string) {
    const selected = next as EditorSource
    setError('')
    setSource(selected)
    form.setFieldValue('source', selected === 'migration' ? 'managed' : selected)
  }

  async function choosePackage() {
    setError('')
    try {
      const file = await native<string | null>({ action: 'chooseMigrationFile', save: false })
      if (file) setPath(file)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  async function chooseRoot() {
    setError('')
    try {
      const root = await browseRoot()
      if (root) form.setFieldValue('root', root)
    } catch (reason) {
      setError('无法选择资料目录：' + (reason instanceof Error ? reason.message : String(reason)))
    }
  }

  function requestClose() {
    if (!submitting.current && !saving) close()
  }

  const rootHelp = editing ? '已有实例的资料目录不可修改。'
    : importing ? '迁移包会恢复到新目录。留空可在默认资料位置自动创建。'
    : source === 'managed' ? '留空将自动建立独立目录；选择自定义目录时，该目录必须为空。'
    : '直接使用所选资料目录，并保留已有登录资料。'
  const rootPlaceholder = importing ? '留空使用默认位置，或输入尚不存在的新目录'
    : source === 'managed' ? '默认：' + (defaultRoot || '自动建立独立目录') + '（自定义目录须为空）'
    : '选择包含 desktop-data 和 codex-home 的资料目录'
  const submitLabel = importing ? (busy ? '导入中…' : '导入并创建实例') : (busy ? '保存中…' : '保存实例')

  return (
    <Dialog isOpen purpose={busy ? 'required' : 'info'} onOpenChange={open => { if (!open) requestClose() }}
      width={576} maxHeight="90dvh" padding={0}>
      <div className="flex max-h-[90dvh] flex-col overflow-hidden">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={editing ? '编辑实例' : '新增实例'}
            onOpenChange={busy ? undefined : requestClose} />
        </div>
        <form id="profile-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4"
          onSubmit={event => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit() }}>
          {!editing && (
            <Field label="实例来源" isGroupLabel inputID="profile-source"
              labelTooltip="新建实例会创建独立资料。历史实例使用已有的独立资料。导入实例从迁移包恢复。源实例沿用原版应用的资料、代理和窗口外观。">
              <SegmentedControl id="profile-source" label="实例来源" value={source} onChange={selectSource} isDisabled={busy}>
                <SegmentedControlItem value="managed" label="新建实例" />
                <SegmentedControlItem value="imported" label="历史实例" />
                <SegmentedControlItem value="migration" label="导入实例" />
                <SegmentedControlItem value="default" label="源实例" />
              </SegmentedControl>
            </Field>
          )}
          <form.Field name="name">{field => (
            <TextInput id="profile-name" label="实例名称" value={field.state.value} {...{ maxLength: 40 }}
              status={fieldError(field.state.meta.errors)} onBlur={field.handleBlur} onChange={field.handleChange} />
          )}</form.Field>
          <form.Field name="note">{field => (
            <TextInput id="profile-note" label="账号备注" placeholder="例如 工作账号，可留空" {...{ maxLength: 200 }}
              value={field.state.value} status={fieldError(field.state.meta.errors)} onChange={field.handleChange} />
          )}</form.Field>
          {source !== 'default' && (
            <form.Field name="color">{field => (
              <div className="flex items-end gap-2">
                <TextInput id="profile-color" label="图标颜色" width="100%" value={field.state.value}
                  status={fieldError(field.state.meta.errors)} onChange={field.handleChange} />
                <input type="color" aria-label="选择图标颜色" className="size-8 shrink-0 cursor-pointer"
                  value={/^#[0-9a-f]{6}$/i.test(field.state.value) ? field.state.value : '#000000'}
                  onChange={event => field.handleChange(event.currentTarget.value)} />
              </div>
            )}</form.Field>
          )}
          {importing && (
            <>
              <Field label="导入内容" isGroupLabel inputID="migration-parts"
                description="至少选择一项。选择实例资料时会按迁移包内容恢复其依赖的登录配置。"
                status={importSelectionValid ? undefined : { type: 'error', message: '请至少选择一种导入类型。' }}>
                <div id="migration-parts" role="group" aria-label="导入内容" className="flex flex-wrap gap-3">
                  <CheckboxInput label="登录状态" value={importLogin} onChange={setImportLogin} isDisabled={busy} />
                  <CheckboxInput label="实例资料" value={importInstance} onChange={setImportInstance} isDisabled={busy} />
                </div>
              </Field>
              <div className="flex items-end gap-2">
                <TextInput id="migration-path" label="资料包" placeholder="选择 .mawemig 文件" width="100%"
                  description="支持 ChatGPT 独立实例的迁移包。" value={path} onChange={setPath}
                  status={!path.trim() && error ? { type: 'error' } : undefined} isDisabled={busy} />
                <Button label="选择导入文件" isIconOnly icon={<FolderOpen size={16} />}
                  isDisabled={busy} onClick={choosePackage} />
              </div>
              <TextInput id="migration-password" label="导入密码" type="password" autoComplete="off"
                value={password} onChange={setPassword} isDisabled={busy} description="迁移包密码须为 6 到 1024 个字符。" />
            </>
          )}
          {source !== 'default' && (
            <>
              <form.Field name="root">{field => (
                <div className="flex items-end gap-2" title={editing ? field.state.value : rootPlaceholder}>
                  <TextInput id="profile-root" label="资料目录" width="100%" value={field.state.value}
                    placeholder={rootPlaceholder} labelTooltip={rootHelp} isDisabled={editing} onChange={field.handleChange} />
                  <Button label="选择资料目录" isIconOnly icon={<FolderOpen size={16} />} isDisabled={editing}
                    onClick={chooseRoot} />
                </div>
              )}</form.Field>
              <form.Field name="proxy">{field => (
                <ProxyEditor value={field.state.value} onChange={field.handleChange} status={fieldError(field.state.meta.errors)} />
              )}</form.Field>
            </>
          )}
          {!editing && <CheckboxInput id="launch-after" label="保存后启动" value={launchAfter} onChange={setLaunchAfter} />}
        </form>
        {error && <p role="alert" className="max-h-24 shrink-0 overflow-y-auto px-5 pb-2 text-destructive">{error}</p>}
        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button label="取消" isDisabled={busy} onClick={requestClose} />
          <Button label={submitLabel} variant="primary" form="profile-form" type="submit" isDisabled={busy} />
        </div>
      </div>
    </Dialog>
  )
}
