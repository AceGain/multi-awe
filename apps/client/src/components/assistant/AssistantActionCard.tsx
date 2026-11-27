import { Collapsible } from '@astryxdesign/core/Collapsible'
import { Check, CircleAlert, Clock, LoaderCircle, X } from 'lucide-react'
import type { AssistantPlan, AssistantToolOutput, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import type { AssistantQuestion } from '@multi-awe/shared/assistant-local'
import AssistantActionForm from './AssistantActionForm'
import AssistantQuestionForm from './AssistantQuestion'
import AssistantLocalDetails from './AssistantLocalDetails'
import { operationTarget, operationTitle } from './workspace-operation'

const statuses = {
  ok: { label: '已完成', icon: Check },
  pending: { label: '等待状态确认', icon: Clock },
  error: { label: '操作失败', icon: CircleAlert },
  cancelled: { label: '已取消', icon: X },
}

function approvalLabel(approval: NonNullable<AssistantToolOutput['approval']>) {
  if (approval.audit?.source === 'user') return approval.approved ? '用户已确认' : '用户已拒绝'
  if (approval.audit?.source === 'host') return '审批已失效'
  if (approval.approved) return 'AI 已批准'
  return approval.audit ? 'AI 未批准' : 'AI 转交人工审批'
}

function localResult(data: AssistantToolOutput['data']) {
  if (typeof data === 'string') return data
  if (!data || typeof data !== 'object') return ''
  if ('encoding' in data && data.encoding === 'base64') {
    const bytes = 'bytes' in data && typeof data.bytes === 'number' ? ` · ${data.bytes} 字节` : ''
    if ('content' in data && typeof data.content === 'string') {
      return data.content.length ? `Base64${bytes}\n${data.content}` : 'Base64 · 空文件（0 字节）'
    }
    const written = 'bytes' in data && data.bytes === 0 ? '已写入空文件（0 字节）' : '已写入文件' + bytes
    return 'path' in data && typeof data.path === 'string' ? written + '\n' + data.path : written
  }
  if ('content' in data && typeof data.content === 'string') return data.content || '（空文件）'
  if ('stdout' in data && 'stderr' in data) {
    const lines = ['exitCode' in data && `退出码 ${data.exitCode}`, data.stdout,
      data.stderr && `标准错误\n${data.stderr}`,
      'stdoutTruncated' in data && data.stdoutTruncated && '标准输出已截断。',
      'stderrTruncated' in data && data.stderrTruncated && '标准错误已截断。']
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
  if (question && !plan) return <AssistantQuestionForm {...{ question, busy, onSubmit, onCancel }} />
  if (plan?.kind === 'form' && plan.fields.length)
    return <AssistantActionForm key={revision} {...{ plan, error, onSubmit, onCancel }} busy={!!busy} />
  if (plan?.kind !== 'result') return <p className="flex min-h-7 items-center gap-2 py-1 text-sm text-muted-foreground" role="status">
    {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}{busy ? '正在处理操作…' : '等待审批'}
  </p>
  const { output, details } = plan
  const { label, icon: Icon } = statuses[output.status]
  return <Collapsible defaultIsOpen={false} aria-busy={!!busy} trigger={<span className="flex min-w-0 items-center gap-2 text-sm">
    <span className={'inline-flex shrink-0 items-center gap-2 ' + (output.status === 'error' ? 'text-destructive' : '')}><Icon size={16} />{label}</span>
    {local ? <><span className="shrink-0">{operationTitle(local.input)}</span><span className="truncate font-mono text-xs">{operationTarget(local.input)}</span></> :
      <span className="truncate">{output.message}</span>}
  </span>}>
    <div className="my-1 ms-2 flex min-w-0 flex-col gap-2 border-s ps-4 text-sm select-text">
      <p className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{output.message}</p>
      {output.approval && <p className="break-words text-muted-foreground">{approvalLabel(output.approval)}
        {output.approval.reason !== output.message && ' · ' + output.approval.reason}</p>}
      {details && <p className="max-h-60 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{details}</p>}
      {local && <AssistantLocalDetails input={local.input} />}
      {output.data != null && (local || !details) && <pre className="max-h-80 overflow-auto bg-muted p-2 text-xs whitespace-pre-wrap break-all">
        {local ? localResult(output.data) : JSON.stringify(output.data, null, 2)}</pre>}
    </div>
  </Collapsible>
}
