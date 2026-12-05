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
import { native, NativeError, nativeMessage, type NativeMessage } from '@/services/native'
import { translate as t, useTranslate } from '@/i18n'

export type ExportScope = NonNullable<Extract<Request, { action: 'exportInstance' }>['scope']>

const validatePath = ({ value }: { value: string }) => value.trim() ? undefined : t('common.required')
function validatePassword({ value }: { value: string }) {
  const length = Array.from(value).length
  return length >= 6 && length <= 1024 ? undefined : t('migration.passwordLength')
}
function errorStatus(errors: (string | undefined)[]) {
  const message = errors.find(Boolean)
  return message ? { type: 'error' as const, message } : undefined
}

export default function InstanceExportDialog({ profile, onExported, close }: {
  profile: Profile
  onExported: (scope: ExportScope, message?: string) => void
  close: () => void
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; canSwitchToData?: boolean } | null>(null)
  const pending = useRef(false)
  const mounted = useRef(true)
  const passwordInput = useRef<HTMLInputElement>(null)
  const supportsDataOnly = profile.app !== 'chatgpt'
  const scopeHelp = {
    login: supportsDataOnly ? 'migration.desktopSignInExportHelp' : 'migration.signInExportHelp',
    instance: 'migration.fullExportHelp',
    data: 'migration.dataOnlyExportHelp',
  } as const
  const form = useForm({
    defaultValues: { scope: 'login' as ExportScope, path: '', password: '', confirm: '' },
    onSubmit: async ({ value: { path, scope, password }, formApi }) => {
      if (pending.current) return
      pending.current = true
      setBusy(true)
      setError(null)
      let message: string | undefined
      try {
        const response = await native<NativeMessage | null>({ action: 'exportInstance', id: profile.id, path, password, scope })
        message = response ? nativeMessage(response) : undefined
      } catch (reason) {
        if (mounted.current) {
          setError({
            message: reason instanceof Error ? reason.message : t('migration.exportFailed'),
            canSwitchToData: supportsDataOnly && scope === 'instance' && reason instanceof NativeError
              && reason.code === 'DESKTOP_FULL_CREDENTIALS_UNAVAILABLE',
          })
        }
        return
      } finally {
        formApi.setFieldValue('password', '')
        formApi.setFieldValue('confirm', '')
        pending.current = false
        if (mounted.current) setBusy(false)
      }
      onExported(scope, message)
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
  function changeScope(scope: ExportScope) {
    form.setFieldValue('scope', scope)
    if (error?.canSwitchToData) setError(null)
  }
  async function browse() {
    try {
      const path = await native<string | null>({ action: 'chooseMigrationFile', save: true })
      if (mounted.current && !pending.current && path) form.setFieldValue('path', path)
    } catch (reason) {
      if (mounted.current) setError({ message: reason instanceof Error ? reason.message : String(reason) })
    }
  }
  return (
    <Dialog isOpen onOpenChange={changeOpen} purpose={busy ? 'required' : 'info'} width={576} maxHeight="90dvh" padding={0}>
      <div className="flex max-h-[90dvh] min-h-0 flex-col">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={t('instances.export')} onOpenChange={busy ? undefined : changeOpen}
            subtitle={t('migration.exportDescription', { name: profile.name })} />
        </div>
        <form id="instance-export-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-5"
          onSubmit={event => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit() }}>
          <form.Field name="scope">{field => (
            <Field label={t('migration.exportContents')} isGroupLabel inputID="export-scope">
              <div className="flex flex-col items-start gap-2">
                <SegmentedControl id="export-scope" label={t('migration.exportContents')}
                  aria-describedby="export-scope-help" value={field.state.value} isDisabled={busy}
                  onChange={value => {
                    if (value === 'login' || value === 'instance' || (supportsDataOnly && value === 'data')) changeScope(value)
                  }}>
                  <SegmentedControlItem value="login" label={t('migration.credentialsOnly')} />
                  <SegmentedControlItem value="instance" label={t('migration.fullExport')} />
                  {supportsDataOnly && <SegmentedControlItem value="data" label={t('migration.dataOnly')} />}
                </SegmentedControl>
                <p id="export-scope-help" aria-live="polite" className="text-xs text-(--color-text-secondary)">
                  {t(scopeHelp[field.state.value])}
                </p>
              </div>
            </Field>
          )}</form.Field>
          <form.Field name="path" validators={{ onChange: validatePath, onSubmit: validatePath }}>{field => (
            <div className="flex items-center gap-2">
              <TextInput id="export-path" label={t('migration.savePackage')} width="100%" value={field.state.value}
                placeholder={t('migration.filePlaceholder')} description={t('migration.newFileHelp')}
                onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
              <IconButton label={t('migration.browseSave')} icon={<FolderOpen size={16} />} onClick={browse} isDisabled={busy} />
            </div>
          )}</form.Field>
          <form.Field name="password" validators={{ onChange: validatePassword, onSubmit: validatePassword }}>{field => (
            <TextInput id="export-password" ref={passwordInput} type="password" autoComplete="new-password" label={t('migration.password')}
              description={t('migration.exportPasswordHelp')} value={field.state.value}
              onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
          )}</form.Field>
          <form.Field name="confirm" validators={{
            onChangeListenTo: ['password'],
            onChange: ({ value, fieldApi }) => value === fieldApi.form.state.values.password ? undefined : t('migration.passwordMismatch'),
            onSubmit: ({ value, fieldApi }) => value === fieldApi.form.state.values.password ? undefined : t('migration.passwordMismatch'),
          }}>{field => (
            <TextInput id="export-confirm" type="password" autoComplete="new-password" label={t('migration.confirmPassword')}
              value={field.state.value} onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy} />
          )}</form.Field>
          {error && <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-(--color-text-error)">{error.message}</p>
            {error.canSwitchToData && <Button type="button" size="sm" label={t('migration.switchToDataOnly')}
              onClick={() => { changeScope('data'); passwordInput.current?.focus() }} />}
          </div>}
        </form>
        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button label={t('common.cancel')} isDisabled={busy} onClick={() => changeOpen(false)} />
          <Button type="submit" form="instance-export-form" label={busy ? t('migration.exporting') : t('migration.encryptExport')} variant="primary" isDisabled={busy} />
        </div>
      </div>
    </Dialog>
  )
}
