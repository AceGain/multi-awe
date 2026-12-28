import type { ReactNode } from 'react'
import { IconButton } from '@astryxdesign/core/IconButton'
import { TextInput, type TextInputProps } from '@astryxdesign/core/TextInput'
import { FolderOpen } from 'lucide-react'

export function FieldHelp({ id, children, live }: { id: string; children: string; live?: boolean }) {
  return <p id={id} aria-live={live ? 'polite' : undefined} className="text-xs text-(--color-text-secondary)">{children}</p>
}

type TextFieldProps = Pick<TextInputProps,
  'label' | 'description' | 'placeholder' | 'value' | 'onChange' | 'onBlur' | 'onKeyDown' | 'status' | 'isDisabled' | 'type' | 'autoComplete'
> & { id: string; action?: ReactNode; title?: string }

export function FormTextField({ id, description, action, title, ...input }: TextFieldProps) {
  const help = description && description !== input.status?.message ? description : undefined
  // Let the label and detached status span the grid. Only the control shares a row with the action.
  return <div title={title} className={action
    ? 'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1'
    : 'grid min-w-0 gap-1'}>
    <TextInput {...input} id={id} aria-describedby={help ? id + '-help' : undefined}
      statusVariant="detached" containerStyle={{ display: 'contents' }} containerClassName="*:col-span-full"
      controlStyle={{ gridColumn: 1 }} />
    {action && <div className="col-start-2 row-start-2 flex">{action}</div>}
    {help && <div className="col-span-full"><FieldHelp id={id + '-help'}>{help}</FieldHelp></div>}
  </div>
}

type PathFieldProps = Omit<TextFieldProps, 'action' | 'type' | 'autoComplete'> & {
  browseLabel: string
  onBrowse: () => void
}

function normalizeMixedPath(value: string) {
  const path = value.trimStart()
  if (!path.includes('\\') || !path.includes('/')) return value
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^?.\\/])/i.test(path)) return value
  return value.replaceAll('/', '\\')
}

export function PathField({ browseLabel, onBrowse, onChange, ...input }: PathFieldProps) {
  return <FormTextField {...input} onChange={(value, event) => onChange?.(normalizeMixedPath(value), event)} action={
    <IconButton data-browse="" label={browseLabel} icon={<FolderOpen size={16} />} isDisabled={input.isDisabled} onClick={onBrowse} />
  } />
}
