import { useId, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { Field } from '@astryxdesign/core/Field'
import { IconButton } from '@astryxdesign/core/IconButton'
import { useListFocus } from '@astryxdesign/core/hooks'
import { TextInput } from '@astryxdesign/core/TextInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { ArrowDown, ArrowUp, FolderOpen } from 'lucide-react'
import type { AssistantField, AssistantPlan, AssistantValue } from '@/services/assistant-actions'
import { chooseDirectory, native } from '@/services/native'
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
      {field.options?.map(option => <Button key={option.value} size="sm" label={option.label} isDisabled={busy}
        variant={value === option.value ? 'primary' : 'secondary'} aria-pressed={value === option.value}
        onClick={() => onChange(value === option.value ? '' : option.value)} />)}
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
  const [values, setValues] = useState<Values>(() => {
    const defaults = { ...plan.values }
    for (const field of plan.fields) defaults[field.name] ??= field.kind === 'checkbox' ? false : field.kind === 'order' ? [] : ''
    return defaults
  })
  const [attempted, setAttempted] = useState(false)
  const [picking, setPicking] = useState(false)
  const pickerActive = useRef(false)
  const [pickerError, setPickerError] = useState('')
  const visible = plan.fields.filter(field => !field.visibleWhen || field.visibleWhen.values.includes(String(values[field.visibleWhen.name] ?? '')))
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
        await native<string | null>({ action: 'chooseMigrationFile', save: field.kind === 'saveFile' })
      if (path) setValue(field.name, path)
    } catch (reason) {
      setPickerError(reason instanceof Error ? reason.message : t('assistantAction.pickerFailed'))
    } finally {
      pickerActive.current = false
      setPicking(false)
    }
  }
  return <Card maxWidth="36rem" width="100%" aria-busy={busy || picking}>
    <form className="flex flex-col gap-3" onSubmit={e => {
      e.preventDefault()
      if (busy || pickerActive.current) return
      setAttempted(true)
      if (!visible.some(validation)) onSubmit(values)
    }}>
      <h3 className="font-semibold">{plan.title}</h3>
      {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}
      {visible.map(field => {
        const value = values[field.name]
        const update = (next: AssistantValue) => setValue(field.name, next)
        const message = attempted ? validation(field) : undefined
        const props = { id: formId + '-' + field.name, label: field.label, isDisabled: busy, width: '100%',
          status: message ? { type: 'error' as const, message } : undefined }
        const text = String(value ?? '')
        const ids = Array.isArray(value) ? value : []
        if (field.kind === 'checkbox') return <CheckboxInput key={field.name} {...props} value={value === true} onChange={update} />
        if (field.kind === 'textarea') return <TextArea key={field.name} {...props} value={text} onChange={update} />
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
                <IconButton size="sm" label={t('assistantAction.moveUp', { name: label })} icon={<ArrowUp size={14} />} isDisabled={busy || !index} onClick={() => move(index - 1)} />
                <IconButton size="sm" label={t('assistantAction.moveDown', { name: label })} icon={<ArrowDown size={14} />} isDisabled={busy || index === ids.length - 1} onClick={() => move(index + 1)} />
              </div>
            </div></li>
          })}</ol>
          {message && <p className="text-sm text-destructive" role="alert">{message}</p>}
        </fieldset>
        if (field.kind === 'color') return <Field key={field.name} inputID={props.id} label={field.label}>
          <input type="color" className="w-14" id={props.id} value={text} disabled={busy} onChange={e => update(e.currentTarget.value)} />
        </Field>
        if (field.kind === 'directory' || field.kind === 'openFile' || field.kind === 'saveFile')
          return <div key={field.name} className="flex items-end gap-2">
            <TextInput {...props} value={text} onChange={update} />
            <IconButton label={t('assistantAction.chooseField', { label: field.label })} icon={<FolderOpen size={16} />} isDisabled={busy || picking} onClick={() => void browse(field)} />
          </div>
        return <TextInput key={field.name} {...props} type={field.kind === 'password' ? 'password' : 'text'} value={text} onChange={update} />
      })}
      {plan.details && <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{plan.details}</p>}
      {(error || pickerError) && <p role="alert" className="text-sm text-destructive">{error || pickerError}</p>}
      <div className="flex justify-end gap-2">
        <Button label={t('common.cancel')} size="sm" isDisabled={busy || picking} onClick={onCancel} />
        <Button label={busy ? t('assistantAction.executing') : plan.submitLabel} size="sm" type="submit" variant="primary" isLoading={busy} isDisabled={busy || picking} />
      </div>
    </form>
  </Card>
}
