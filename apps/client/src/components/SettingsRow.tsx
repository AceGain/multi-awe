import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/VStack'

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
    <Card variant="muted" width="100%" padding={4}>
      <VStack as="section" aria-labelledby={headingId} gap={3}>
        <div className="flex flex-col items-start gap-2 @min-[480px]/settings:flex-row @min-[480px]/settings:items-center">
          <div className="min-w-0 flex-1">
            <Text as="h3" id={headingId} type="label">{title}</Text>
            {summary && <div className="mt-1 wrap-anywhere text-sm text-muted-foreground">{summary}</div>}
          </div>
          {(actions || editor) && <div className="flex max-w-full flex-wrap items-center gap-2">
            {actions}
            {editor && <Button ref={trigger} size="sm" variant="ghost" label={editing ? '取消' : editLabel}
              aria-label={(editing ? '取消编辑' : editLabel) + title} aria-expanded={editing} aria-controls={editorId}
              isDisabled={editDisabled} onClick={() => onEditingChange?.(!editing)} />}
          </div>}
        </div>
        {editing && editor && <div id={editorId}>{editor}</div>}
        {children}
      </VStack>
    </Card>
  )
}
