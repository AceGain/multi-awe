import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'
import { useTranslate } from '@/i18n'

export default function AssistantQuestionForm({ question, busy, onSubmit, onCancel }: {
  question: AssistantQuestion
  busy?: boolean
  onSubmit: (values: { answer: string | string[] }) => void
  onCancel: () => void
}) {
  const t = useTranslate()
  const [answer, setAnswer] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const multi = question.selectionMode === 'multi_select'
  const value = question.options?.length ? (multi ? selected : selected[0]) : answer.trim()
  return <form className="flex max-w-xl flex-col gap-3 rounded-lg border p-4"
    onSubmit={e => { e.preventDefault(); if (value?.length && !busy) onSubmit({ answer: value }) }}>
    <fieldset disabled={busy} className="flex min-w-0 flex-col items-stretch gap-2">
      <legend className="mb-2 text-sm font-medium whitespace-pre-wrap">{question.question}</legend>
      {question.options?.length ? question.options.map(option =>
        <Button key={option.label} aria-pressed={selected.includes(option.label)}
          variant="outline" className="h-auto justify-start gap-1 whitespace-normal aria-pressed:border-primary aria-pressed:bg-muted"
          onClick={() => setSelected(prev =>
            !multi ? [option.label] : prev.includes(option.label) ? prev.filter(item => item !== option.label) : [...prev, option.label])}
          type="button" aria-label={[option.label, option.description].filter(Boolean).join(' ')} disabled={busy}>
          <span className="flex flex-col items-start whitespace-normal text-start">{option.label}
            {option.description && <span className="font-normal text-muted-foreground">{option.description}</span>}</span>
        </Button>) :
        <Textarea aria-label={t('assistant.yourAnswer')} placeholder={t('assistant.answerPlaceholder')} value={answer} onChange={e => setAnswer(e.target.value)} disabled={busy} />}
    </fieldset>
    <div className="flex justify-end gap-2">
      <Button size="sm" onClick={onCancel} type="button" variant="ghost" disabled={busy}>{t('assistant.skipQuestion')}</Button>
      <Button size="sm" variant="default" type="submit" disabled={busy || !value?.length}>{t('assistant.submitAnswer')}</Button>
    </div>
  </form>
}
