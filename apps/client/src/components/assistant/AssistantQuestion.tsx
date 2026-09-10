import { useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Card } from '@astryxdesign/core/Card'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'

export default function AssistantQuestionForm({ question, busy, onSubmit, onCancel }: {
  question: AssistantQuestion
  busy?: boolean
  onSubmit: (values: { answer: string | string[] }) => void
  onCancel: () => void
}) {
  const [answer, setAnswer] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const multi = question.selectionMode === 'multi_select'
  const value = question.options?.length ? (multi ? selected : selected[0]) : answer.trim()
  return <Card maxWidth="36rem"><form className="flex flex-col gap-3"
    onSubmit={e => { e.preventDefault(); if (value?.length && !busy) onSubmit({ answer: value }) }}>
    <fieldset disabled={busy} className="flex min-w-0 flex-col items-stretch gap-2">
      <legend className="mb-2 text-sm font-medium whitespace-pre-wrap">{question.question}</legend>
      {question.options?.length ? question.options.map(option =>
        <Button key={option.label} label={[option.label, option.description].filter(Boolean).join(' ')} aria-pressed={selected.includes(option.label)} isDisabled={busy}
          variant={selected.includes(option.label) ? 'primary' : 'secondary'} onClick={() => setSelected(prev =>
            !multi ? [option.label] : prev.includes(option.label) ? prev.filter(item => item !== option.label) : [...prev, option.label])}>
          <span className="flex flex-col items-start whitespace-normal text-start">{option.label}
            {option.description && <span className="text-xs font-normal">{option.description}</span>}</span>
        </Button>) :
        <TextArea label="你的回答" isLabelHidden placeholder="输入你的回答" value={answer} onChange={setAnswer} isDisabled={busy} />}
    </fieldset>
    <div className="flex justify-end gap-2">
      <Button label="跳过" size="sm" isDisabled={busy} onClick={onCancel} />
      <Button label="提交回答" size="sm" variant="primary" type="submit" isDisabled={busy || !value?.length} />
    </div>
  </form></Card>
}
