import { useEffect, useImperativeHandle, useState, type Ref } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Check, Copy, Eye, EyeOff } from 'lucide-react'
import { FormTextField } from './FormFields'
import { useTranslate } from '@/i18n'

export type ExportPasswordHandle = { take: () => string | undefined }

type Props = { id: string; busy: boolean; ref: Ref<ExportPasswordHandle> }

const linkStyle = 'text-xs font-medium text-(--color-text-secondary) hover:underline disabled:opacity-50'

export default function ExportPassword({ id, busy, ref }: Props) {
  const t = useTranslate()
  const [custom, setCustom] = useState(false)
  const [revision, setRevision] = useState(0)
  return <div className="relative grid min-w-0 gap-2">
    <button type="button" disabled={busy} className={linkStyle + ' absolute end-0 top-0 z-10'} onClick={() => setCustom(!custom)}>
      {t(custom ? 'migration.automaticPassword' : 'migration.customPassword')}
    </button>
    {!custom && <label className="text-sm font-semibold" htmlFor={id + '-generated'}>{t('migration.password')}</label>}
    {custom ? <CustomPassword {...{ id, busy, ref }} /> :
      <GeneratedPassword key={revision} {...{ id, busy, ref }} reset={() => setRevision(n => n + 1)} />}
  </div>
}

function GeneratedPassword({ id, busy, ref, reset }: Props & { reset: () => void }) {
  const t = useTranslate()
  const [password, setPassword] = useState('')
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(false)
  const [seen, setSeen] = useState(false)
  const [saved, setSaved] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'busy' | 'ok' | 'failed'>('idle')

  useEffect(() => {
    if (busy || password || failed) return
    let active = true
    invoke<string>('generate_migration_password').then(value => {
      if (!active) return
      if (value) setPassword(value)
      else setFailed(true)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [busy, password, failed])

  useImperativeHandle(ref, () => ({
    take() {
      if (!password || !saved || !seen || busy || copy === 'busy') {
        setAttempted(true)
        return
      }
      reset()
      return password
    },
  }))

  async function copyPassword() {
    setCopy('busy')
    try {
      await navigator.clipboard.writeText(password)
      setSeen(true)
      setCopy('ok')
    } catch {
      setCopy('failed')
    }
  }

  if (failed) return <div role="alert" className="text-sm text-(--color-text-error)">
    {t('migration.generateFailed')} <button type="button" className={linkStyle} onClick={reset}>{t('common.retry')}</button>
  </div>

  return <>
    <div className="flex min-w-0 items-center gap-2">
      <output id={id + '-generated'} aria-live="off" className="min-w-0 flex-1 select-none rounded-md border px-3 py-2 font-mono text-sm [overflow-wrap:anywhere]">
        {shown ? password : '••••-••••-••••-••••-••••-••••-••••'}
      </output>
      <IconButton label={t(shown ? 'migration.hidePassword' : 'migration.showPassword')}
        icon={shown ? <EyeOff size={16} /> : <Eye size={16} />} isDisabled={!password || busy}
        onClick={() => { setShown(!shown); setSeen(true) }} />
      <IconButton label={t('migration.copyPassword')} icon={copy === 'ok' ? <Check size={16} /> : <Copy size={16} />}
        isDisabled={!password || busy || copy === 'busy'} onClick={() => void copyPassword()} />
    </div>
    <p className="text-xs text-(--color-text-secondary)">{t('migration.generatedHelp')}</p>
    {copy === 'ok' && <p role="status" className="text-xs">{t('migration.copiedPassword')}</p>}
    {copy === 'failed' && <p role="alert" className="text-xs text-(--color-text-error)">{t('migration.copyFailed')}</p>}
    <CheckboxInput label={t('migration.generatedSaved')} value={saved} onChange={setSaved} isDisabled={!seen || busy} />
    {attempted && !saved && <p role="alert" className="text-xs text-(--color-text-error)">{t('migration.saveFirst')}</p>}
  </>
}

function CustomPassword({ id, busy, ref }: Props) {
  const t = useTranslate()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [attempted, setAttempted] = useState(false)
  const length = Array.from(password).length
  const invalid = length < 15 || length > 1024
  useImperativeHandle(ref, () => ({
    take() {
      if (invalid || password !== confirm || busy) {
        setAttempted(true)
        return
      }
      setPassword('')
      setConfirm('')
      setAttempted(false)
      return password
    },
  }))
  return <>
    <FormTextField id={id + '-password'} type="password" autoComplete="new-password" label={t('migration.password')}
      description={t('migration.exportPasswordHelp')} value={password} onChange={setPassword} isDisabled={busy}
      status={attempted && invalid ? { type: 'error', message: t('migration.exportPasswordHelp') } : undefined} />
    <FormTextField id={id + '-confirm'} type="password" autoComplete="new-password" label={t('migration.confirmPassword')}
      value={confirm} onChange={setConfirm} isDisabled={busy}
      status={attempted && confirm !== password ? { type: 'error', message: t('migration.passwordMismatch') } : undefined} />
  </>
}
