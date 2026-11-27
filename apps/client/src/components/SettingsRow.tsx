import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Divider } from '@astryxdesign/core/Divider'

type Props = {
  title: string
  children?: ReactNode
  summary?: ReactNode
  actions?: ReactNode
  editor?: ReactNode
  editing?: boolean
  editDisabled?: boolean
  editLabel?: string
  onEditingChange?: (editing: boolean) => void
}

export default function SettingsRow({ title, children, summary, actions, editor, editLabel = '编辑',
  editing = false, editDisabled, onEditingChange }: Props) {
  const headingId = useId()
  const editorId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(editing)
  useEffect(() => {
    if (wasEditing.current && !editing && document.activeElement === document.body) trigger.current?.focus()
    wasEditing.current = editing
  }, [editing])

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
        <div className="min-w-[min(10rem,100%)] flex-1">
          <h3 id={headingId} className="text-sm font-semibold">{title}</h3>
          {summary && <div className="mt-1 wrap-anywhere text-sm text-muted-foreground">{summary}</div>}
        </div>
        {(actions || editor) && <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
          {actions}
          {editor && <Button ref={trigger} size="sm" variant="ghost" label={editing ? '取消' : editLabel}
            aria-label={(editing ? '取消编辑' : editLabel) + title} aria-expanded={editing} aria-controls={editorId}
            isDisabled={editDisabled} onClick={() => onEditingChange?.(!editing)} />}
        </div>}
      </div>
      {editing && editor && <div id={editorId} className="pb-4">{editor}</div>}
      {children}
      <Divider />
    </section>
  )
}
