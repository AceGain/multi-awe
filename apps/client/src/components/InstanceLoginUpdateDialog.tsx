import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { FormTextField, PathField } from './FormFields'
import { inputLimits, type Profile } from '@multi-awe/shared'
import { useTranslate } from '@/i18n'
import { native } from '@/services/native'

export default function InstanceLoginUpdateDialog({ profile, canUpdate, onUpdated, close }: {
  profile: Profile
  canUpdate: boolean
  onUpdated: () => void
  close: () => void
}) {
  const t = useTranslate()
  const [path, setPath] = useState('')
  const [password, setPassword] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const passwordLength = Array.from(password).length
  const passwordInvalid = passwordLength < inputLimits.importPasswordMin || passwordLength > inputLimits.migrationPasswordMax
  const [error, setError] = useState('')
  const [updating, setUpdating] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function changeOpen(open: boolean) { if (!open && !pending.current) close() }

  async function browse() {
    try {
      const chosen = await native<string | null>({ action: 'chooseMigrationFile', save: false })
      if (mounted.current && !pending.current && chosen) {
        setPath(chosen)
        setError('')
      }
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canUpdate || pending.current) return
    setError('')
    if (!path.trim() || passwordInvalid) {
      setShowErrors(true)
      document.getElementById(!path.trim() ? 'login-update-package' : 'login-update-password')?.focus()
      return
    }
    setShowErrors(false)
    pending.current = true
    setUpdating(true)
    setPassword('')
    try {
      await native({ action: 'updateInstanceLogin', id: profile.id, path: path.trim(), password })
      onUpdated()
      if (mounted.current) close()
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : t('migration.updateLoginFailed'))
    } finally {
      pending.current = false
      if (mounted.current) setUpdating(false)
    }
  }

  return (
    <Dialog isOpen onOpenChange={changeOpen} purpose={updating ? 'required' : 'info'} width={576} maxHeight="90dvh" padding={0}>
      <div className="flex max-h-[90dvh] min-h-0 flex-col">
        <div className="shrink-0 border-b px-5 py-3">
          <DialogHeader title={t('migration.updateLogin')} onOpenChange={updating ? undefined : changeOpen}
            subtitle={t('migration.updateLoginDescription', { name: profile.name })} />
        </div>
        <form id="instance-login-update-form" className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5" onSubmit={submit}>
          <PathField id="login-update-package" label={t('migration.package')} placeholder={t('migration.filePlaceholder')}
            value={path} isDisabled={updating} onChange={value => { setPath(value); setError('') }}
            status={showErrors && !path.trim() ? { type: 'error', message: t('migration.selectPackage') } : undefined}
            browseLabel={t('migration.browseImport')} onBrowse={browse} />
          <FormTextField id="login-update-password" label={t('migration.password')} type="password" autoComplete="off"
            value={password} isDisabled={updating} description={t('migration.passwordLength')}
            status={showErrors && passwordInvalid ? { type: 'error', message: t('migration.passwordLength') } : undefined}
            onChange={value => { setPassword(value); setError('') }} />
          {!canUpdate && <p role="status">{t('migration.stopToUpdateLogin')}</p>}
          {error && <p role="alert" className="text-(--color-text-error)">{error}</p>}
        </form>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
          <Button label={t('common.cancel')} isDisabled={updating} onClick={() => changeOpen(false)} />
          <Button type="submit" form="instance-login-update-form" variant="primary" isDisabled={updating || !canUpdate}
            label={updating ? t('migration.updatingLogin') : t('migration.updateLogin')} />
        </div>
      </div>
    </Dialog>
  )
}
