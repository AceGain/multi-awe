import ExportPassword, { type ExportPasswordHandle } from '../ExportPassword'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useListFocus } from '@astryxdesign/core/hooks'
import { ArrowDown, ArrowUp, FolderOpen } from 'lucide-react'
import { isAssistantFieldVisible, type AssistantField, type AssistantPlan, type AssistantValue } from '@/services/assistant-actions'
import { chooseDirectory, chooseExportFile, native } from '@/services/native'
import { useTranslate } from '@/i18n'

type Values = Record<string, AssistantValue>

function OptionField({ field, value, busy, error, onChange }: {
  field: AssistantField; value: AssistantValue; busy: boolean; error?: string; onChange: (value: string) => void
}) {
  const errorId = useId()
  const { listRef, handleFocus, handleKeyDown } = useListFocus<HTMLFieldSetElement>({
    itemSelector: 'button', orientation: 'both', hasRovingTabIndex: true,
  })
  return <fieldset ref={listRef} disabled={busy} className="min-w-0" onFocus={handleFocus} onKeyDown={handleKeyDown}
    aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}>
    <legend className="mb-1 text-sm font-medium">{field.label}</legend>
    <div className="flex max-h-44 flex-wrap gap-1 overflow-y-auto">
      {field.options?.map(option => <Button key={option.value} size="sm" variant="outline" type="button"
        className="aria-pressed:bg-muted" disabled={busy} aria-pressed={value === option.value}
        onClick={() => onChange(value === option.value ? '' : option.value)}>{option.label}</Button>)}
    </div>
    {error && <p id={errorId} className="text-sm text-destructive" role="alert">{error}</p>}
  </fieldset>
}

export default function AssistantActionForm({ plan, busy, error, onSubmit, onCancel }: {
  plan: Extract<AssistantPlan, { kind: 'form' }>
  busy: boolean
  error?: string
  onSubmit: (values: Values) => void
  onCancel: () => void
}) {
  const t = useTranslate()
  const formId = useId()
  const secret = useRef<ExportPasswordHandle>(null)
  const [values, setValues] = useState<Values>(() => {
    const defaults = { ...plan.values }
    for (const field of plan.fields) defaults[field.name] ??= field.kind === 'checkbox' ? false : field.kind === 'order' ? [] : ''
    return defaults
  })
  const [attempted, setAttempted] = useState(false)
  const [picking, setPicking] = useState(false)
  const pickerActive = useRef(false)
  const [pickerError, setPickerError] = useState('')
  const visible = plan.fields.filter(field => isAssistantFieldVisible(field, values))
  function setValue(name: string, value: AssistantValue) { setValues(prev => ({ ...prev, [name]: value })) }
  function validation(field: AssistantField) {
    const value = values[field.name]
    if (field.required && (typeof value === 'string' ? !value.trim() : Array.isArray(value) && !value.length))
      return t('assistantTool.requiredField', { label: field.label })
  }
  async function browse(field: AssistantField) {
    if (pickerActive.current || busy) return
    pickerActive.current = true
    setPicking(true)
    setPickerError('')
    try {
      const path = field.kind === 'directory' ? await chooseDirectory() :
        field.kind === 'saveFile' ? await chooseExportFile(plan.targetId) :
          await native<string | null>({ action: 'chooseMigrationFile', save: false })
      if (path) setValue(field.name, path)
    } catch (reason) {
      setPickerError(reason instanceof Error ? reason.message : t('assistantAction.pickerFailed'))
    } finally {
      pickerActive.current = false
      setPicking(false)
    }
  }
  return <Card size="sm" className="w-full max-w-xl px-4" aria-busy={busy || picking}>
    <form className="flex flex-col gap-3" onSubmit={e => {
      e.preventDefault()
      if (busy || pickerActive.current) return
      setAttempted(true)
      if (visible.some(validation)) return
      if (plan.action === 'exportInstance') {
        const password = secret.current?.take()
        if (password) onSubmit({ ...values, password })
      } else onSubmit(values)
    }}>
      <h3 className="font-semibold">{plan.title}</h3>
      {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}
      {visible.map(field => {
        const value = values[field.name]
        const update = (next: AssistantValue) => setValue(field.name, next)
        const message = attempted ? validation(field) : undefined
        const id = formId + '-' + field.name
        const props = { id, disabled: busy, 'aria-invalid': message ? true : undefined, 'aria-describedby': message ? id + '-error' : undefined }
        const text = String(value ?? '')
        const ids = Array.isArray(value) ? value : []
        if (field.kind === 'options') return <OptionField key={field.name} {...{ field, value, busy }}
          error={message} onChange={update} />
        if (field.kind === 'order') return <fieldset key={field.name} disabled={busy}>
          <legend className="mb-1 text-sm font-medium">{field.label}</legend>
          <ol className="max-h-56 list-decimal overflow-y-auto ps-5">{ids.map((id, index) => {
            const label = field.options?.find(o => o.value === id)?.label ?? id
            const move = (to: number) => {
              const next = [...ids]
              next[index] = ids[to]!
              next[to] = id
              update(next)
            }
            return <li key={id}><div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">{label}</span>
              <div className="flex gap-1">
                <Button size="icon-sm" onClick={() => move(index - 1)} type="button" variant="outline"
                  aria-label={t('assistantAction.moveUp', { name: label })} disabled={busy || !index}><ArrowUp size={14} /></Button>
                <Button size="icon-sm" onClick={() => move(index + 1)} type="button" variant="outline"
                  aria-label={t('assistantAction.moveDown', { name: label })}
                  disabled={busy || index === ids.length - 1}><ArrowDown size={14} /></Button>
              </div>
            </div></li>
          })}</ol>
          {message && <p className="text-sm text-destructive" role="alert">{message}</p>}
        </fieldset>
        if (field.kind === 'checkbox') return <label key={id} className="flex items-center gap-2 text-sm">
          <Checkbox {...props} checked={value === true} onCheckedChange={checked => update(checked === true)} />{field.label}
        </label>
        const browseable = field.kind === 'directory' || field.kind === 'openFile' || field.kind === 'saveFile'
        return <div key={id} className="grid gap-1.5">
          <label htmlFor={id} className="text-sm font-medium">{field.label}</label>
          <div className="flex items-center gap-2">
            {field.kind === 'textarea' ? <Textarea {...props} value={text} onChange={e => update(e.target.value)} /> :
              <Input {...props} type={field.kind === 'password' || field.kind === 'color' ? field.kind : 'text'}
                className={field.kind === 'color' ? 'w-14' : undefined} value={text} onChange={e => update(e.target.value)} />}
            {browseable && <Button type="button" variant="outline" size="icon-sm" onClick={() => void browse(field)}
              aria-label={t('assistantAction.chooseField', { label: field.label })} disabled={busy || picking}><FolderOpen size={16} /></Button>}
          </div>
          {message && <p id={id + '-error'} className="text-sm text-destructive" role="alert">{message}</p>}
        </div>
      })}
      {plan.action === 'exportInstance' && <ExportPassword id={formId} busy={busy} ref={secret} />}
      {plan.details && <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{plan.details}</p>}
      {(error || pickerError) && <p role="alert" className="text-sm text-destructive">{error || pickerError}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" onClick={onCancel} type="button" variant="outline" disabled={busy || picking}>{t('common.cancel')}</Button>
        <Button size="sm" type="submit" variant="default" disabled={busy || picking} aria-busy={busy}>{busy ? t('assistantAction.executing') : plan.submitLabel}</Button>
      </div>
    </form>
  </Card>
}
