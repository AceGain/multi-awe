import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Field } from '@astryxdesign/core/Field'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { FieldHelp, FormTextField } from './FormFields'
import { useTranslate } from '@/i18n'

export type ExportPasswordHandle = {
  read: () => Promise<{ password: string; generated: boolean } | undefined>
}

type Props = { busy: boolean; ref: Ref<ExportPasswordHandle> }

export default function ExportPassword({ busy, ref }: Props) {
  const t = useTranslate()
  const [custom, setCustom] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [attempted, setAttempted] = useState(false)
  const generated = useRef('')
  const length = Array.from(password).length
  const invalid = length < 15 || length > 1024

  useImperativeHandle(ref, () => ({
    async read() {
      if (custom) {
        if (invalid || password !== confirm) {
          setAttempted(true)
          return
        }
        return { password, generated: false }
      }
      // Reuse the same password if writing the package fails and the user retries.
      generated.current ||= await invoke<string>('generate_migration_password').catch(() => '')
      if (!generated.current) throw new Error(t('migration.generateFailed'))
      return { password: generated.current, generated: true }
    },
  }))

  function changeMode(value: string) {
    if (custom === (value === 'custom')) return
    setCustom(value === 'custom')
    generated.current = ''
    setPassword('')
    setConfirm('')
    setAttempted(false)
  }

  return <>
    <Field label={t('migration.passwordMode')} isGroupLabel inputID="export-mode">
      <div className="flex flex-col items-start gap-1">
        <SegmentedControl id="export-mode" label={t('migration.passwordMode')} value={custom ? 'custom' : 'auto'}
          isDisabled={busy} onChange={changeMode} aria-describedby={custom ? undefined : 'export-mode-help'}>
          <SegmentedControlItem value="auto" label={t('migration.automaticPassword')} />
          <SegmentedControlItem value="custom" label={t('migration.customPassword')} />
        </SegmentedControl>
        {!custom && <FieldHelp id="export-mode-help">{t('migration.generatedHelp')}</FieldHelp>}
      </div>
    </Field>
    {custom && <>
      <FormTextField id="export-password" type="password" autoComplete="new-password" label={t('migration.password')}
        description={t('migration.exportPasswordHelp')} value={password} onChange={setPassword} isDisabled={busy}
        status={attempted && invalid ? { type: 'error', message: t('migration.exportPasswordHelp') } : undefined} />
      <FormTextField id="export-confirm" type="password" autoComplete="new-password" label={t('migration.confirmPassword')}
        value={confirm} onChange={setConfirm} isDisabled={busy}
        status={attempted && password !== confirm ? { type: 'error', message: t('migration.passwordMismatch') } : undefined} />
    </>}
  </>
}
