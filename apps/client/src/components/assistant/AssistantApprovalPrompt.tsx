import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ChevronRight, CornerDownLeft, Hand } from 'lucide-react'
import type { AssistantPlan, AssistantValue } from '@/services/assistant-actions'
import type { LocalRequest } from '@/services/assistant-conversation'
import AssistantLocalDetails from './AssistantLocalDetails'
import { operationTarget, operationTitle } from './workspace-operation'
import { useTranslate, type Translate } from '@/i18n'

function categoryFor(t: Translate, input?: LocalRequest['input']) {
  if (!input) return t('approval.title')
  if (input.action === 'agentTool') return { ask_user: t('approval.question'), web_search: t('approval.webSearch'), web_fetch: t('approval.webAccess'), multiAwe: t('approval.instanceManagement'), skill: t('approval.skill'), skill_search: t('approval.skill'), skill_read: t('approval.skill') }[input.tool]
  if (input.action === 'runCommand') return t('approval.commands')
  if (input.action === 'workspaceTool' && ['get_process_output', 'kill_process'].includes(input.tool)) return t('approval.backgroundProcess')
  return t('approval.fileAccess')
}

export default function AssistantApprovalPrompt({ requestId, local, plan, error, onAllow, onDeny }: {
  requestId: string
  local?: LocalRequest
  plan?: Extract<AssistantPlan, { kind: 'form' }>
  error?: string
  onAllow: (id: string, values: Record<string, AssistantValue>) => void
  onDeny: (id: string) => void
}) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const titleId = useId()
  const detailsId = useId()
  const receipt = !!local?.decision
  const input = local?.input
  const title = receipt ? t('approval.verify') : input ? t('approval.allowAction', { action: operationTitle(input, t) }) : plan?.title
  const description = !receipt && input?.action === 'writeFile'
    ? input.overwrite === false ? t('approval.createOnly') : t('approval.overwrite')
    : !receipt && input?.action === 'readFile' ? t('approval.modelAccess') : plan?.description
  useEffect(() => { if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true }) }, [])
  const allow = () => onAllow(requestId, plan?.values ?? {})
  return <section ref={panel} tabIndex={-1} aria-labelledby={titleId} className="min-w-0 outline-none" onKeyDown={e => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Escape' && !receipt) { e.preventDefault(); onDeny(requestId) }
    else if (e.key === 'Enter' && e.target === panel.current) { e.preventDefault(); allow() }
  }}>
    <Card size="sm" className="rounded-[0.75rem] px-4 shadow-md/8"><div className="flex max-h-[min(65dvh,32rem)] min-h-0 flex-col gap-3">
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain select-text">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Hand size={14} />{categoryFor(t, input)}</div>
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
          <Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls={detailsId}
            onClick={() => setExpanded(prev => !prev)} type="button"><ChevronRight size={14} className={expanded ? 'rotate-90' : ''} />{expanded ? t('approval.hideDetails') : t('approval.showDetails')}</Button>
        </div>}
        {!receipt && <Button size="sm" onClick={() => onDeny(requestId)} type="button" className="rounded-full px-3" variant="outline">{t('approval.deny')}<kbd aria-hidden="true">Esc</kbd></Button>}
        <Button size="sm" className="rounded-full px-3" variant="default" onClick={allow} type="button">{receipt ? t('approval.verifyResult') : t('approval.allowOnce')}<CornerDownLeft size={14} /></Button>
      </div>
    </div></Card>
  </section>
}
