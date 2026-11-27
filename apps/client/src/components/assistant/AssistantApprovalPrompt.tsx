import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { ChevronRight, CornerDownLeft, Hand } from 'lucide-react'
import type { AssistantPlan, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import AssistantLocalDetails from './AssistantLocalDetails'
import { operationTarget, operationTitle } from './workspace-operation'

function categoryFor(input?: LocalRequest['input']) {
  if (!input) return '操作审批'
  if (input.action === 'agentTool') return { ask_user: '提问', web_search: '网络搜索', web_fetch: '网页访问', multiAwe: '实例管理', skill: '技能', skill_search: '技能', skill_read: '技能' }[input.tool]
  if (input.action === 'runCommand') return '命令执行'
  if (input.action === 'workspaceTool' && ['get_process_output', 'kill_process'].includes(input.tool)) return '后台进程'
  return '文件访问'
}

export default function AssistantApprovalPrompt({ requestId, local, plan, error, onAllow, onDeny }: {
  requestId: string
  local?: LocalRequest
  plan?: Extract<AssistantPlan, { kind: 'form' }>
  error?: string
  onAllow: (id: string, values: Record<string, AssistantValue>) => void
  onDeny: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const titleId = useId()
  const detailsId = useId()
  const receipt = !!local?.decision
  const input = local?.input
  const title = receipt ? '核对上次操作的执行结果？' : input ? '允许助手' + operationTitle(input) + '？' : plan?.title
  const description = !receipt && input?.action === 'writeFile'
    ? input.overwrite === false ? '只创建新文件，目标已存在时会停止写入。' : '如果文件已存在，将覆盖其内容。'
    : !receipt && input?.action === 'readFile' ? '文件内容将发送给当前模型。' : plan?.description
  useEffect(() => { if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true }) }, [])
  const allow = () => onAllow(requestId, plan?.values ?? {})
  return <section ref={panel} tabIndex={-1} aria-labelledby={titleId} className="min-w-0 outline-none" onKeyDown={e => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Escape' && !receipt) { e.preventDefault(); onDeny(requestId) }
    else if (e.key === 'Enter' && e.target === panel.current) { e.preventDefault(); allow() }
  }}>
    <Card><div className="flex max-h-[min(65dvh,32rem)] min-h-0 flex-col gap-3">
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain select-text">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Hand size={14} />{categoryFor(input)}</div>
        <h3 id={titleId} className="font-semibold break-words">{title}</h3>
        {local?.reviewReason && <p className="text-sm whitespace-pre-wrap">{local.reviewReason}</p>}
        {input && <code dir="auto" className="max-h-20 overflow-y-auto whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">{operationTarget(input)}</code>}
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
        <div id={detailsId} hidden={!expanded}>{expanded && (input ? <AssistantLocalDetails input={input} /> :
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{plan?.details}</p>)}</div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {(input || plan?.details) && <div className="mr-auto">
          <Button variant="ghost" size="sm" label={expanded ? '收起详情' : '查看详情'} aria-expanded={expanded} aria-controls={detailsId}
            icon={<ChevronRight size={14} className={expanded ? 'rotate-90' : ''} />} onClick={() => setExpanded(prev => !prev)} />
        </div>}
        {!receipt && <Button label="拒绝" size="sm" endContent={<kbd aria-hidden="true">Esc</kbd>} onClick={() => onDeny(requestId)} />}
        <Button label={receipt ? '核对结果' : '允许一次'} size="sm" variant="primary" endContent={<CornerDownLeft size={14} />} onClick={allow} />
      </div>
    </div></Card>
  </section>
}
