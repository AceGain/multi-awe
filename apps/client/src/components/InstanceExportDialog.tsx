import { useEffect, useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { invoke } from '@tauri-apps/api/core'
import { Check, CircleCheck, Copy, FolderOpen } from 'lucide-react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { Field } from '@astryxdesign/core/Field'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import ExportPassword, { type ExportPasswordHandle } from './ExportPassword'
import { FieldHelp, PathField } from './FormFields'
import type { Profile, Request } from '@multi-awe/shared'
import { chooseExportFile, defaultExportPath, native } from '@/services/native'
import { translate as t, useTranslate } from '@/i18n'

type ExportScope = Extract<Request, { action: 'exportInstance' }>['scope']
type ExportResult = { path: string; password?: string }

const validatePath = ({ value }: { value: string }) => value.trim() ? undefined : t('common.required')
function errorStatus(errors: (string | undefined)[]) {
  const message = errors.find(Boolean)
  return message ? { type: 'error' as const, message } : undefined
}

export default function InstanceExportDialog({ profile, onExported, close }: {
  profile: Profile
  onExported: () => void
  close: () => void
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ExportResult>()
  const [copy, setCopy] = useState<'idle' | 'busy' | 'ok' | 'failed'>('idle')
  const [confirmClose, setConfirmClose] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)
  const secret = useRef<ExportPasswordHandle>(null)
  const copyButton = useRef<HTMLButtonElement>(null)
  const finishButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const form = useForm({
    defaultValues: { scope: 'login' as ExportScope, path: '' },
    onSubmit: async ({ value: { path, scope } }) => {
      if (pending.current || result) return
      pending.current = true
      setBusy(true)
      setError('')
      try {
        const input = await secret.current?.read()
        if (!input || !mounted.current) return
        const response = await native<{ path: string }>({
          action: 'exportInstance', id: profile.id, path, password: input.password, scope,
        })
        if (mounted.current) setResult({ path: response.path, password: input.generated ? input.password : undefined })
      } catch (reason) {
        if (mounted.current) setError(reason instanceof Error ? reason.message : t('migration.exportFailed'))
        return
      } finally {
        pending.current = false
        if (mounted.current) setBusy(false)
      }
      onExported()
    },
  })
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let active = true
    void defaultExportPath(profile.id).then(path => {
      if (active && path && !form.getFieldMeta('path')?.isDirty) {
        form.setFieldValue('path', path, { dontUpdateMeta: true })
      }
    })
    return () => { active = false }
  }, [form, profile.id])
  useEffect(() => {
    if (!result) return
    if (confirmClose) backButton.current?.focus()
    else (copyButton.current ?? finishButton.current)?.focus()
  }, [result, confirmClose])

  function changeOpen(open: boolean) {
    if (open || pending.current || copy === 'busy') return
    if (result?.password && copy !== 'ok') setConfirmClose(value => !value)
    else close()
  }

  async function copyPassword() {
    if (!result?.password || copy === 'busy') return
    setCopy('busy')
    try {
      await navigator.clipboard.writeText(result.password)
      setCopy('ok')
      setConfirmClose(false)
    } catch {
      setCopy('failed')
    }
  }

  async function revealPackage() {
    if (!result) return
    setError('')
    try {
      await invoke('reveal_migration_package', { path: result.path })
    } catch {
      setError(t('migration.revealFailed'))
    }
  }
  async function browse() {
    try {
      const path = await chooseExportFile(profile.id)
      if (mounted.current && !pending.current && path) form.setFieldValue('path', path)
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason))
    }
  }
  return (
    <Dialog isOpen onOpenChange={changeOpen} purpose={busy ? 'required' : 'info'} width={576} maxHeight="90dvh" padding={0}>
      {result ? <div className="flex max-h-[90dvh] min-h-0 flex-col">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={<span role="status" className="inline-flex items-center gap-2">
            <CircleCheck size={20} className="text-(--color-text-success)" />{t('migration.exportSuccess')}
          </span>} onOpenChange={changeOpen} />
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
          <div className="grid gap-1">
            <p className="text-sm font-semibold">{t('migration.saveLocation')}</p>
            <p dir="ltr" className="select-text text-sm break-all text-(--color-text-secondary)">{result.path}</p>
          </div>
          {result.password && <div className="grid gap-2">
            <label className="text-sm font-semibold" htmlFor="export-generated">{t('migration.password')}</label>
            <div className="flex flex-wrap items-center gap-2">
              <output id="export-generated" dir="ltr" aria-live="off"
                className="min-w-0 flex-auto select-text rounded-md border px-3 py-2 font-mono text-sm [overflow-wrap:anywhere]">
                {result.password}
              </output>
              <Button ref={copyButton} label={t(copy === 'ok' ? 'migration.copiedPassword' : 'migration.copyPassword')}
                icon={copy === 'ok' ? <Check size={16} /> : <Copy size={16} />}
                isDisabled={copy === 'busy'} onClick={copyPassword} />
            </div>
            <p className="text-xs text-(--color-text-secondary)">{t('migration.keepPassword')}</p>
            {copy === 'failed' && <p role="alert" className="text-sm text-(--color-text-error)">{t('migration.copyFailed')}</p>}
          </div>}
          {error && <p role="alert" className="text-sm text-(--color-text-error)">{error}</p>}
        </div>
        <div className="shrink-0 border-t px-5 py-3">
          {confirmClose ? <>
            <p role="alert" className="mb-3 text-sm">{t('migration.closeWarning')}</p>
            <div className="flex justify-end gap-2">
              <Button label={t('migration.closeAnyway')} isDisabled={copy === 'busy'} onClick={close} />
              <Button ref={backButton} variant="primary" label={t('migration.keepOpen')} onClick={() => setConfirmClose(false)} />
            </div>
          </> : <div className="flex flex-wrap justify-end gap-2">
            <Button label={t('migration.openFolder')} icon={<FolderOpen size={16} />} onClick={revealPackage} />
            <Button ref={finishButton} variant="primary" label={t('migration.done')} isDisabled={copy === 'busy'} onClick={() => changeOpen(false)} />
          </div>}
        </div>
      </div> : <div className="flex max-h-[90dvh] min-h-0 flex-col">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={t('instances.export')} onOpenChange={busy ? undefined : changeOpen}
            subtitle={t('migration.exportDescription', { name: profile.name })} />
        </div>
        <form id="instance-export-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-5"
          onSubmit={event => { event.preventDefault(); event.stopPropagation(); void form.handleSubmit() }}>
          <form.Field name="scope">{field => (
            <Field label={t('migration.exportContents')} isGroupLabel inputID="export-scope">
              <div className="flex flex-col items-start gap-1">
                <SegmentedControl id="export-scope" label={t('migration.exportContents')}
                  aria-describedby="export-scope-help" value={field.state.value} isDisabled={busy}
                  onChange={value => { if (value === 'login' || value === 'instance') field.handleChange(value) }}>
                  <SegmentedControlItem value="login" label={t('migration.credentialsOnly')} />
                  <SegmentedControlItem value="instance" label={t('migration.fullExport')} />
                </SegmentedControl>
                <FieldHelp id="export-scope-help" live>
                  {t(field.state.value === 'instance' ? 'migration.fullExportHelp' : 'migration.signInExportHelp')}
                </FieldHelp>
              </div>
            </Field>
          )}</form.Field>
          <form.Field name="path" validators={{ onChange: validatePath, onSubmit: validatePath }}>{field => (
            <PathField id="export-path" label={t('migration.saveLocation')} value={field.state.value}
              placeholder={t('migration.savePlaceholder')} description={t('migration.newFileHelp')}
              onChange={field.handleChange} status={errorStatus(field.state.meta.errors)} isDisabled={busy}
              browseLabel={t('migration.browseSave')} onBrowse={browse} />
          )}</form.Field>
          <ExportPassword busy={busy} ref={secret} />
          {error && <p role="alert" className="text-(--color-text-error)">{error}</p>}
        </form>
        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button label={t('common.cancel')} isDisabled={busy} onClick={() => changeOpen(false)} />
          <Button type="submit" form="instance-export-form" label={busy ? t('migration.exporting') : t('migration.encryptExport')} variant="primary" isDisabled={busy} />
        </div>
      </div>}
    </Dialog>
  )
}
