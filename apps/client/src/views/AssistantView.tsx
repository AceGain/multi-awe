import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { ArrowDown, ChevronRight, Plus, Settings2, Sparkles } from 'lucide-react'
import AssistantActionCard from '@/components/assistant/AssistantActionCard'
import AssistantApprovalPrompt from '@/components/assistant/AssistantApprovalPrompt'
import AssistantAttachmentChip from '@/components/assistant/AssistantAttachmentChip'
import AssistantComposer from '@/components/assistant/AssistantComposer'
import AssistantResponse from '@/components/assistant/AssistantResponse'
import type { Message } from '@/services/assistant-conversation'
import type { AssistantPlan } from '@/services/assistant-actions'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import './AssistantView.css'
import { useTranslate } from '@/i18n'

function replyDuration(start: number | undefined, end: number) {
  if (start === undefined || end < start) return
  const seconds = Math.floor((end - start) / 1000)
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}

function groupMessages(history: Message[]) {
  const groups: Message[][] = []
  for (const message of history) {
    const group = groups.at(-1)
    if (message.role === 'assistant' && group?.[0]?.role === 'assistant') group.push(message)
    else groups.push([message])
  }
  return groups
}

type AssistantStore = ReturnType<typeof useAssistantStore>
type Approval = {
  id: string
  local?: NonNullable<AssistantStore['cards'][string]['local']>
  plan?: Extract<AssistantPlan, { kind: 'form' }>
  error?: string
}
function firstApproval(cards: AssistantStore['cards']): Approval | undefined {
  for (const [id, card] of Object.entries(cards)) {
    if (card.busy) continue
    if (card.local && !card.plan) return { id, local: card.local, error: card.error }
    if (card.plan?.kind === 'form' && !card.plan.fields.length) return { id, plan: card.plan, error: card.error }
  }
}

function ErrorBanner({ title, message, children }: { title: string; message: string; children?: ReactNode }) {
  return <Alert variant="destructive"><AlertTitle>{title}</AlertTitle>
    <AlertDescription><p className="break-words">{message}</p>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </AlertDescription>
  </Alert>
}

function EmptyState({ icon, title, description, actions }: { icon: ReactNode; title: string; description: string; actions?: ReactNode }) {
  return <Empty className="m-auto"><EmptyHeader>
    <EmptyMedia variant="icon">{icon}</EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{description}</EmptyDescription>
  </EmptyHeader>{actions}</Empty>
}

function ConfirmDialog({ title, description, cancelLabel, actionLabel, onAction, onOpenChange }: {
  title: string; description: string; cancelLabel: string; actionLabel: string; onAction: () => void; onOpenChange: (open: boolean) => void
}) {
  const opener = useRef<HTMLElement | null>(null)
  return <AlertDialog open onOpenChange={onOpenChange}><AlertDialogContent className="assistant-theme"
    onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null }}
    onCloseAutoFocus={event => {
      event.preventDefault()
      const target = opener.current
      if (target?.isConnected && target !== document.body && !target.matches(':disabled')) target.focus()
      else document.querySelector<HTMLTextAreaElement>('.assistant-theme textarea')?.focus({ preventScroll: true })
    }}>
    <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader>
    <AlertDialogFooter><AlertDialogCancel>{cancelLabel}</AlertDialogCancel><AlertDialogAction onClick={onAction}>{actionLabel}</AlertDialogAction></AlertDialogFooter>
  </AlertDialogContent></AlertDialog>
}

function ConversationStatus({ canRecover }: { canRecover: boolean }) {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const settings = useSettingsDialogStore()
  if (!desktop) return <EmptyState icon={<Sparkles />} title={t('assistant.openInDesktop')} description={t('assistant.desktopHelp')} />
  if (assistant.sessionLoadError) return <ErrorBanner title={t('assistant.localConversationFailed')} message={assistant.sessionLoadError}>
    <Button size="sm" onClick={() => assistant.connect(true)} type="button" variant="outline">{t('settings.reload')}</Button>
  </ErrorBanner>
  if (assistant.providerRestoreError || (assistant.connectionError && !assistant.pending))
    return <ErrorBanner title={assistant.providerRestoreError ? t('assistantSettings.restoreProviderFailed') : t('assistantSettings.connectionFailed')} message={assistant.providerRestoreError || assistant.connectionError}>
      <Button size="sm" onClick={() => assistant.connect(true)} type="button" variant="outline">{assistant.providerRestoreError ? t('settings.reload') : t('assistantSettings.reconnect')}</Button>
      {assistant.providerRestoreError && <Button size="sm" aria-haspopup="dialog" onClick={() => settings.showProvider()} type="button" variant="outline">{t('assistant.editProvider')}</Button>}
    </ErrorBanner>
  if (!assistant.connecting && !assistant.savedProfile && assistant.model?.configured === false)
    return <EmptyState icon={<Settings2 />} title={t('assistant.noProvider')} description={t('assistant.startHelp')}
      actions={<Button size="sm" aria-haspopup="dialog" onClick={() => settings.showProvider()} type="button">{t('assistant.configureProvider')}</Button>} />
  if (assistant.sessionReady && !assistant.messages.length && !assistant.localIds.length && !canRecover)
    return <EmptyState icon={<Sparkles />} title={t('assistant.emptyTitle')} description={t('assistant.emptyHelp')} />
  return null
}

function MessageTurn({ messages, assistant, approvalId, timeFormat }: {
  messages: Message[]; assistant: AssistantStore; approvalId?: string; timeFormat: Intl.DateTimeFormat
}) {
  const t = useTranslate()
  const { role, createdAt } = messages[0]!
  const isUser = role === 'user'
  const time = isUser ? createdAt : messages.at(-1)!.endedAt
  const duration = !isUser && time != null ? replyDuration(createdAt, time) : undefined
  return <article data-role={role} className={'message-turn group/turn relative flex min-w-0 flex-col ' +
    (isUser ? 'max-w-[85%] self-end gap-2 rounded-[0.5rem] bg-muted px-3.5 py-2' : 'assistant-turn self-stretch')}>
    <span className="sr-only">{isUser ? t('assistant.you') : t('assistant.title')}</span>
    {messages.map(message => <Fragment key={message.id}>{message.parts.map((part, index) => {
      if (part.type === 'text') return isUser ? <p key={index} className="break-words whitespace-pre-wrap text-sm leading-relaxed">{part.text}</p> :
        part.text.trim() && <div key={index} data-part="text"><AssistantResponse text={part.text}
          streaming={assistant.generating && assistant.pending?.responseId === message.id && index === message.parts.length - 1} /></div>
      if (part.type === 'reasoning-summary' && part.text.trim()) return <Collapsible key={index} data-part="activity" className="flex min-w-0 flex-col">
        <CollapsibleTrigger className="assistant-disclosure group">{part.kind === 'thinking' ? t('assistant.thinking') : t('assistant.thinkingSummary')}<ChevronRight className="size-3.5 group-data-[state=open]:rotate-90" /></CollapsibleTrigger>
        <CollapsibleContent className="my-1 ms-2 border-s ps-4 text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{part.text}</CollapsibleContent>
      </Collapsible>
      if (part.type === 'attachment') return <AssistantAttachmentChip key={index} file={part.file} data-part="attachment" />
      if (part.type !== 'tool' || part.toolCallId === approvalId) return null
      const card = assistant.cards[part.toolCallId]
      if (!card && !assistant.generating) return null
      return <div key={index} data-part="activity">{card ? <AssistantActionCard {...card}
        onSubmit={values => assistant.submit(part.toolCallId, values)} onCancel={() => assistant.cancel(part.toolCallId)} /> :
        <p className="flex min-h-7 items-center text-sm text-muted-foreground" role="status">{t('assistant.preparingAction')}</p>}</div>
    })}</Fragment>)}
    <footer tabIndex={time === null ? undefined : 0}
      className={'absolute top-full w-max pt-(--turn-detail-gap) text-xs/3.5 text-muted-foreground tabular-nums opacity-0 transition-opacity select-none group-hover/turn:opacity-100 group-has-focus-visible/turn:opacity-100 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none ' +
        (isUser ? 'end-0' : 'start-0') + (time === null ? ' invisible' : '')}>
      {time == null ? t('assistant.missingTime') : <><time dateTime={new Date(time).toISOString()}>{timeFormat.format(time)}</time>
        {duration && <span> · {t('assistant.elapsed', { duration })}</span>}</>}
    </footer>
  </article>
}

export default function AssistantView() {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }), [locale])
  const assistant = useAssistantStore()
  const manager = useManagerStore()
  const settings = useSettingsDialogStore()
  const scroll = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [atEnd, setAtEnd] = useState(true)
  const [composerHeight, setComposerHeight] = useState(0)
  const [newChatOpen, setNewChatOpen] = useState(false)
  const hasContent = !!(assistant.messages.length || assistant.localIds.length || assistant.draft || assistant.attachments.length)
  const canRecover = !!manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT')
  const groups = groupMessages(assistant.messages)
  const approval = firstApproval(assistant.cards)
  const inlineLocalIds = assistant.localIds.filter(id => id !== approval?.id)
  const toolbar = desktop ? document.getElementById('page-actions') : null

  const scrollToLatest = useCallback(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
    pinned.current = true
    setAtEnd(true)
  }, [])
  useEffect(() => { void assistant.connect() }, [assistant])
  useLayoutEffect(() => {
    scrollToLatest()
    const observer = new ResizeObserver(() => {
      setComposerHeight(composer.current?.getBoundingClientRect().height ?? 0)
      if (pinned.current) scrollToLatest()
    })
    if (composer.current) observer.observe(composer.current, { box: 'border-box' })
    if (content.current) observer.observe(content.current)
    return () => observer.disconnect()
  }, [scrollToLatest])
  async function send() {
    pinned.current = true
    setAtEnd(true)
    await assistant.send()
    if (pinned.current) scrollToLatest()
  }

  return <section aria-label={t('assistant.conversation')} className="assistant-theme flex min-h-0 min-w-0 flex-1 flex-col">
    {toolbar && createPortal(<>
      <Button aria-label={t('settings.providers')} aria-haspopup="dialog" size="sm" variant="ghost"
        className="assistant-theme workspace-action" onClick={() => settings.showProvider()} type="button"
        title={t('settings.providers')}><Settings2 size={16} /><span className="action-label">{t('settings.providers')}</span></Button>
      <Button aria-label={t('assistant.newChat')} size="sm" variant="ghost" className="assistant-theme workspace-action"
        onClick={() => setNewChatOpen(true)} type="button" title={t('assistant.newChat')}
        disabled={!assistant.sessionReady || assistant.busy || !hasContent}><Plus size={16} /><span className="action-label">{t('assistant.newChat')}</span></Button>
    </>, toolbar)}
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [--composer-gap:48px] [scrollbar-gutter:stable_both-edges]"
      style={{ scrollPaddingBottom: 'calc(' + composerHeight + 'px + var(--composer-gap))' }} onScroll={e => {
        const view = e.currentTarget
        pinned.current = view.scrollHeight - view.clientHeight - view.scrollTop <= 80
        setAtEnd(pinned.current)
      }}>
      <div ref={content} className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-3 sm:px-5">
        <div className={'flex min-w-0 flex-1 flex-col gap-4 pt-5 sm:pt-8 ' + (groups.length ? 'pb-(--composer-gap)' : 'pb-6')}>
          {canRecover && <ErrorBanner title={t('settings.configFailed')} message={manager.error}>
            <Button size="sm" onClick={() => assistant.localAction('refresh')} type="button" variant="outline"
              disabled={assistant.busy || manager.loading}>{t('settings.reload')}</Button>
            {manager.backupAvailable && <Button size="sm" onClick={() => assistant.localAction('restoreConfig')} type="button" variant="outline"
              disabled={assistant.busy || manager.loading}>{t('settings.restoreShort')}</Button>}
          </ErrorBanner>}
          <ConversationStatus canRecover={canRecover} />
          {groups.length > 0 && <div className="mt-auto flex flex-col gap-5.5 select-text" role="log" aria-label={t('assistant.history')} aria-busy={assistant.generating}>
            {groups.map(messages => <MessageTurn key={messages[0]!.id} {...{ messages, assistant, timeFormat }} approvalId={approval?.id} />)}
          </div>}
          {inlineLocalIds.length > 0 && <div className="flex flex-col gap-3">{inlineLocalIds.map(id =>
            <AssistantActionCard key={id} {...assistant.cards[id]} onSubmit={values => assistant.submit(id, values)} onCancel={() => assistant.cancel(id)} />)}</div>}
          {assistant.waitingForRuntime && <p role="status" className="text-sm text-muted-foreground">{t('assistant.startingService')}</p>}
          {assistant.error && <ErrorBanner title={t('assistant.failedTitle')} message={assistant.error.message}>
            {assistant.pending && <>
              <Button size="sm" onClick={() => assistant.retry()} type="button" variant="outline"
                disabled={assistant.busy || !!assistant.modelChange}>{t('assistant.retryResponse')}</Button>
              {assistant.pending.input.type === 'message' && <Button size="sm" variant="ghost" onClick={() => assistant.editFailedMessage()} type="button" disabled={assistant.busy}>{t('assistant.editAgain')}</Button>}
            </>}
          </ErrorBanner>}
        </div>
        {desktop && <div ref={composer} className="pointer-events-none sticky bottom-0 shrink-0 bg-linear-to-b from-transparent to-background to-85% pb-3 sm:pb-4">
          {!atEnd && <div className="pointer-events-auto absolute bottom-full left-1/2 mb-2 -translate-x-1/2">
            <Button size="icon-sm" className="rounded-full bg-background shadow-sm dark:bg-background" onClick={scrollToLatest} type="button" variant="outline" aria-label={t('assistant.jumpToLatest')}
              title={t('assistant.jumpToLatest')}><ArrowDown size={16} /></Button>
          </div>}
          <div className="pointer-events-auto">{approval ? <AssistantApprovalPrompt key={approval.id} requestId={approval.id} {...approval}
            onAllow={assistant.submit} onDeny={assistant.cancel} /> : <AssistantComposer key={assistant.conversation.current.sessionId} onSend={send} />}</div>
        </div>}
      </div>
    </div>
    {newChatOpen && <ConfirmDialog onOpenChange={setNewChatOpen} title={t('assistant.newChatConfirm')} description={t('assistant.newChatDescription')}
      cancelLabel={t('common.cancel')} actionLabel={t('assistant.startNewChat')} onAction={() => { setNewChatOpen(false); void assistant.reset() }} />}
    {!settings.open && assistant.modelChange && <ConfirmDialog title={t('assistant.modelChanged')} onOpenChange={open => { if (!open) assistant.modelChange = undefined }}
      description={t('assistant.modelChangedDescription', { from: assistant.modelChange.previousModel, to: assistant.modelChange.model })}
      cancelLabel={t('assistant.continueChat')} actionLabel={t('assistant.startNewChatAfterSwitch')} onAction={() => assistant.reset(true)} />}
  </section>
}
