import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Check, ChevronRight, CircleAlert, Clock, LoaderCircle, X } from 'lucide-react'
import type { AssistantPlan, AssistantToolOutput, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'
import AssistantActionForm from './AssistantActionForm'
import AssistantQuestionForm from './AssistantQuestion'
import AssistantLocalDetails from './AssistantLocalDetails'
import { operationTarget, operationTitle } from './workspace-operation'
import { useTranslate, type Translate } from '@/i18n'

const statuses = {
  ok: { label: 'assistantAction.complete', icon: Check },
  pending: { label: 'assistantAction.pending', icon: Clock },
  error: { label: 'assistantAction.failed', icon: CircleAlert },
  cancelled: { label: 'assistantAction.cancelled', icon: X },
} as const

function approvalLabel(t: Translate, approval: NonNullable<AssistantToolOutput['approval']>) {
  if (approval.audit?.source === 'user') return approval.approved ? t('assistantAction.userApproved') : t('assistantAction.userDenied')
  if (approval.audit?.source === 'host') return t('assistantAction.expired')
  if (approval.approved) return t('assistantAction.aiApproved')
  return approval.audit ? t('assistantAction.aiDenied') : t('assistantAction.escalated')
}

function localResult(t: Translate, data: AssistantToolOutput['data']) {
  if (typeof data === 'string') return data
  if (!data || typeof data !== 'object') return ''
  if ('encoding' in data && data.encoding === 'base64') {
    const bytes = 'bytes' in data && typeof data.bytes === 'number' ? t('assistantAction.bytes', { count: data.bytes }) : ''
    if ('content' in data && typeof data.content === 'string') {
      return data.content.length ? `Base64${bytes}\n${data.content}` : t('assistantAction.emptyBase64')
    }
    const written = 'bytes' in data && data.bytes === 0 ? t('assistantAction.wroteEmpty') : t('assistantAction.wroteFile') + bytes
    return 'path' in data && typeof data.path === 'string' ? written + '\n' + data.path : written
  }
  if ('content' in data && typeof data.content === 'string') return data.content || t('assistantAction.emptyFile')
  if ('stdout' in data && 'stderr' in data) {
    const lines = ['exitCode' in data && t('assistantAction.exitCode', { code: String(data.exitCode) }), data.stdout,
      data.stderr && t('assistantAction.stderr', { output: String(data.stderr) }),
      'stdoutTruncated' in data && data.stdoutTruncated && t('assistantAction.stdoutTruncated'),
      'stderrTruncated' in data && data.stderrTruncated && t('assistantAction.stderrTruncated')]
    return lines.filter(Boolean).join('\n')
  }
  return JSON.stringify(data, null, 2)
}

export default function AssistantActionCard({ plan, busy, revision, error, local, question, onSubmit, onCancel }: {
  plan?: AssistantPlan
  busy?: boolean
  revision?: number
  error?: string
  local?: LocalRequest
  question?: AssistantQuestion
  onSubmit: (values: Record<string, AssistantValue>) => void
  onCancel: () => void
}) {
  const t = useTranslate()
  if (question && !plan) return <AssistantQuestionForm {...{ question, busy, onSubmit, onCancel }} />
  if (plan?.kind === 'form' && plan.fields.length)
    return <AssistantActionForm key={revision} {...{ plan, error, onSubmit, onCancel }} busy={!!busy} />
  if (plan?.kind !== 'result') return <p className="flex min-h-7 items-center gap-2 py-1 text-sm text-muted-foreground" role="status">
    {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}{busy ? t('assistantAction.processing') : t('assistantAction.awaitingApproval')}
  </p>
  const { output, details } = plan
  const { label, icon: Icon } = statuses[output.status]
  return <Collapsible aria-busy={!!busy}><CollapsibleTrigger className="assistant-disclosure group max-w-full"><span className="flex min-w-0 items-center gap-2 text-sm">
    <span className={'inline-flex shrink-0 items-center gap-2 ' + (output.status === 'error' ? 'text-destructive' : '')}><Icon size={16} />{t(label)}</span>
    {local ? <><span className="shrink-0">{operationTitle(local.input, t)}</span><span className="truncate font-mono text-xs">{operationTarget(local.input)}</span></> :
      <span className="truncate">{output.message}</span>}
  </span><ChevronRight className="size-3.5 shrink-0 group-data-[state=open]:rotate-90" /></CollapsibleTrigger>
    <CollapsibleContent className="my-1 ms-2 flex min-w-0 flex-col gap-2 border-s ps-4 text-sm select-text">
      <p className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{output.message}</p>
      {output.approval && <p className="break-words text-muted-foreground">{approvalLabel(t, output.approval)}
        {output.approval.reason !== output.message && ' · ' + output.approval.reason}</p>}
      {details && <p className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{details}</p>}
      {local && <AssistantLocalDetails input={local.input} />}
      {output.data != null && (local || !details) && <pre className="max-h-80 overflow-auto bg-muted p-2 text-xs whitespace-pre-wrap break-all">
        {local ? localResult(t, output.data) : JSON.stringify(output.data, null, 2)}</pre>}
    </CollapsibleContent>
  </Collapsible>
}
