import { useEffect, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Field } from '@astryxdesign/core/Field'
import { IconButton } from '@astryxdesign/core/IconButton'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import { FolderOpen } from 'lucide-react'
import type { Profile, Request } from '@multi-awe/shared'
import { native } from '@/services/native'

export type ExportScope = NonNullable<Extract<Request, { action: 'exportInstance' }>['scope']>

const validatePath = ({ value }: { value: string }) => value.trim() ? undefined : '请填写此项。'
function validatePassword({ value }: { value: string }) {
  const length = Array.from(value).length
  return length >= 6 && length <= 1024 ? undefined : '迁移包密码须为 6 到 1024 个字符。'
}
function errorStatus(errors: (string | undefined)[]) {
  const message = errors.find(Boolean)
  return message ? { type: 'error' as const, message } : undefined
}

export default function InstanceExportDialog({ profile, onExported, close }: {
  profile: Profile
  onExported: (scope: ExportScope) => void
  close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const mounted = useRef(true)
  const form = useForm({
    defaultValues: { scope: 'login' as ExportScope, path: '', password: '', confirm: '' },
    onSubmit: async ({ value: { path, scope, password }, formApi }) => {
      if (pending.current) return
      pending.current = true
      setBusy(true)
      setError('')
      try {
        await native({ action: 'exportInstance', id: profile.id, path, password, scope })
      } catch (reason) {
        if (mounted.current) setError(reason instanceof Error ? reason.message : '导出未完成，请重试。')
        return
      } finally {
        formApi.setFieldValue('password', '')
        formApi.setFieldValue('confirm', '')
        pending.current = false
        if (mounted.current) setBusy(false)
      }
      onExported(scope)
      if (mounted.current) close()
    },
  })
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      form.setFieldValue('password', '')
      form.setFieldValue('confirm', '')
    }
  }, [form])

  function changeOpen(open: boolean) { if (!open && !pending.current) close() }
  async function browse() {
    try {
      const path = await native<string | null>({ action: 'chooseMigrationFile', save: true })
      if (mounted.current && !pending.current && path) form.setFieldValue('path', path)
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  return (
    <Dialog isOpen onOpenChange={changeOpen} purpose={busy ? 'required' : 'info'} width={576} maxHeight="90dvh" padding={0}>
      <div className="flex max-h-[90dvh] min-h-0 flex-col">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title="导出实例" onOpenChange={busy ? undefined : changeOpen}
            subtitle={'为 ' + profile.name + ' 创建加密迁移包。迁移包与密码请分开保管。'} />
        </div>
        <form id="instance-export-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-5"
          onSubmit={event => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit() }}>
          <form.Field name="scope">{field => (
            <Field label="导出内容" isGroupLabel inputID="export-scope" description={field.state.value === 'instance'
              ? '保存登录状态、实例备注、图标颜色和本地资料。导出前请先停止此实例。'
              : '保存 ChatGPT 登录状态，可在新的独立实例中恢复。'}>
              <SegmentedControl id="export-scope" label="导出内容" value={field.state.value} isDisabled={busy}
                onChange={value => { if (value === 'instance' || value === 'login') field.handleChange(value) }}>
                <SegmentedControlItem value="login" label="仅登录状态" />
                <SegmentedControlItem value="instance" label="登录状态和实例" />
              </SegmentedControl>
            </Field>
          )}</form.Field>
          <form.Field name="path" validators={{ onChange: validatePath, onSubmit: validatePath }}>{field => (
            <div className="flex items-center gap-2">
              <TextInput id="export-path" label="保存迁移包" width="100%" value={field.state.value}
                placeholder="选择 .mawemig 文件" description="请为迁移包选择新的文件名。"
                onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
              <IconButton label="选择保存位置" icon={<FolderOpen size={16} />} onClick={browse} isDisabled={busy} />
            </div>
          )}</form.Field>
          <form.Field name="password" validators={{ onChange: validatePassword, onSubmit: validatePassword }}>{field => (
            <TextInput id="export-password" type="password" autoComplete="new-password" label="迁移包密码"
              description="设置至少 6 个字符的密码，导入时需要使用。" value={field.state.value}
              onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
          )}</form.Field>
          <form.Field name="confirm" validators={{
            onChangeListenTo: ['password'],
            onChange: ({ value, fieldApi }) => value === fieldApi.form.state.values.password ? undefined : '两次输入的密码不一致。',
            onSubmit: ({ value, fieldApi }) => value === fieldApi.form.state.values.password ? undefined : '两次输入的密码不一致。',
          }}>{field => (
            <TextInput id="export-confirm" type="password" autoComplete="new-password" label="确认密码"
              value={field.state.value} onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
          )}</form.Field>
          {error && <p role="alert" className="text-(--color-text-error)">{error}</p>}
        </form>
        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button label="取消" isDisabled={busy} onClick={() => changeOpen(false)} />
          <Button type="submit" form="instance-export-form" label={busy ? '导出中…' : '加密导出'} variant="primary" isDisabled={busy} />
        </div>
      </div>
    </Dialog>
  )
}
