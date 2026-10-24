import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { IconButton } from '@astryxdesign/core/IconButton'
import { TextInput } from '@astryxdesign/core/TextInput'
import { FolderOpen } from 'lucide-react'
import type { Profile } from '@multi-awe/shared'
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
    if (!path.trim()) { setError(t('migration.selectPackage')); return }
    const length = Array.from(password).length
    if (length < 6 || length > 1024) { setError(t('migration.passwordLength')); return }
    pending.current = true
    setUpdating(true)
    setError('')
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
          <div className="flex items-end gap-2">
            <TextInput id="login-update-package" label={t('migration.package')} placeholder={t('migration.filePlaceholder')}
              width="100%" value={path} isDisabled={updating} onChange={value => { setPath(value); setError('') }} />
            <IconButton label={t('migration.browseImport')} icon={<FolderOpen size={16} />} onClick={browse} isDisabled={updating} />
          </div>
          <TextInput id="login-update-password" label={t('migration.password')} type="password" autoComplete="off"
            value={password} width="100%" isDisabled={updating}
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
