import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { IconButton } from '@astryxdesign/core/IconButton'
import { ArrowDown, Plus, Settings2, Sparkles } from 'lucide-react'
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
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import './AssistantView.css'

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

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
  return <Banner collapsible={false} status="error" role="alert" title={title} description={<span className="break-words">{message}</span>}>
    {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
  </Banner>
}

function ConversationStatus({ canRecover }: { canRecover: boolean }) {
  const assistant = useAssistantStore()
  const settings = useSettingsDialogStore()
  if (!desktop) return <EmptyState className="m-auto" icon={<Sparkles />} title="请在桌面应用中打开助手" description="助手使用本机实例、设置和托盘会话。" />
  if (assistant.sessionLoadError) return <ErrorBanner title="无法读取本机对话" message={assistant.sessionLoadError}>
    <Button size="sm" label="重新读取" onClick={() => assistant.connect(true)} />
  </ErrorBanner>
  if (assistant.providerRestoreError || (assistant.connectionError && !assistant.pending))
    return <ErrorBanner title={assistant.providerRestoreError ? '无法恢复 AI 供应商配置' : '无法连接助手服务'} message={assistant.providerRestoreError || assistant.connectionError}>
      <Button size="sm" label={assistant.providerRestoreError ? '重新读取' : '重新连接'} onClick={() => assistant.connect(true)} />
      {assistant.providerRestoreError && <Button size="sm" label="编辑 AI 供应商" aria-haspopup="dialog" onClick={() => settings.showProvider()} />}
    </ErrorBanner>
  if (!assistant.connecting && !assistant.savedProfile && assistant.model?.configured === false)
    return <EmptyState className="m-auto" icon={<Settings2 />} title="尚未配置 AI 供应商" description="配置供应商、模型和 API 密钥后，即可开始对话。"
      actions={<Button size="sm" label="配置 AI 供应商" aria-haspopup="dialog" onClick={() => settings.showProvider()} />} />
  if (assistant.sessionReady && !assistant.messages.length && !assistant.localIds.length && !canRecover)
    return <EmptyState className="m-auto" icon={<Sparkles />} title="你想让助手做什么？" description="可以从「查看运行中的实例」或「导出 B 的登录状态」开始。" />
  return null
}

function MessageTurn({ messages, assistant, approvalId }: { messages: Message[]; assistant: AssistantStore; approvalId?: string }) {
  const { role, createdAt } = messages[0]!
  const isUser = role === 'user'
  const time = isUser ? createdAt : messages.at(-1)!.endedAt
  const duration = !isUser && time != null ? replyDuration(createdAt, time) : undefined
  return <article data-role={role} className={'message-turn group/turn relative flex min-w-0 flex-col ' +
    (isUser ? 'max-w-[85%] self-end gap-2 rounded-lg bg-muted px-3.5 py-2' : 'assistant-turn self-stretch')}>
    <span className="sr-only">{isUser ? '你' : '助手'}</span>
    {messages.map(message => <Fragment key={message.id}>{message.parts.map((part, index) => {
      if (part.type === 'text') return isUser ? <p key={index} className="break-words whitespace-pre-wrap text-sm leading-relaxed">{part.text}</p> :
        part.text.trim() && <div key={index} data-part="text"><AssistantResponse text={part.text}
          streaming={assistant.generating && assistant.pending?.responseId === message.id && index === message.parts.length - 1} /></div>
      if (part.type === 'reasoning-summary' && part.text.trim()) return <Collapsible key={index} data-part="activity" defaultIsOpen={false}
        trigger={part.kind === 'thinking' ? '思考内容' : '思考摘要'}>
        <p className="my-1 ms-2 border-s ps-4 text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{part.text}</p>
      </Collapsible>
      if (part.type === 'attachment') return <AssistantAttachmentChip key={index} file={part.file} data-part="attachment" />
      if (part.type !== 'tool' || part.toolCallId === approvalId) return null
      const card = assistant.cards[part.toolCallId]
      if (!card && !assistant.generating) return null
      return <div key={index} data-part="activity">{card ? <AssistantActionCard {...card}
        onSubmit={values => assistant.submit(part.toolCallId, values)} onCancel={() => assistant.cancel(part.toolCallId)} /> :
        <p className="flex min-h-7 items-center text-sm text-muted-foreground" role="status">正在准备操作…</p>}</div>
    })}</Fragment>)}
    <footer tabIndex={time === null ? undefined : 0}
      className={'absolute top-full w-max pt-(--turn-detail-gap) text-xs/3.5 text-muted-foreground tabular-nums opacity-0 transition-opacity select-none group-hover/turn:opacity-100 group-has-focus-visible/turn:opacity-100 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none ' +
        (isUser ? 'end-0' : 'start-0') + (time === null ? ' invisible' : '')}>
      {time == null ? '时间未记录' : <><time dateTime={new Date(time).toISOString()}>{timeFormat.format(time)}</time>
        {duration && <span> · 用时 {duration}</span>}</>}
    </footer>
  </article>
}

export default function AssistantView() {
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

  return <section aria-label="MultiAWE 助手对话" className="flex min-h-0 min-w-0 flex-1 flex-col">
    {toolbar && createPortal(<>
      <Button label="AI 供应商" aria-label="AI 供应商" aria-haspopup="dialog" tooltip="AI 供应商" icon={<Settings2 size={16} />} size="sm" variant="ghost"
        className="workspace-action" onClick={() => settings.showProvider()}><span className="action-label">AI 供应商</span></Button>
      <Button label="新对话" aria-label="新对话" tooltip="新对话" icon={<Plus size={16} />} size="sm" variant="ghost" className="workspace-action"
        isDisabled={!assistant.sessionReady || assistant.busy || !hasContent} onClick={() => setNewChatOpen(true)}><span className="action-label">新对话</span></Button>
    </>, toolbar)}
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [--composer-gap:48px] [scrollbar-gutter:stable_both-edges]"
      style={{ scrollPaddingBottom: 'calc(' + composerHeight + 'px + var(--composer-gap))' }} onScroll={e => {
        const view = e.currentTarget
        pinned.current = view.scrollHeight - view.clientHeight - view.scrollTop <= 80
        setAtEnd(pinned.current)
      }}>
      <div ref={content} className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-3 sm:px-5">
        <div className={'flex min-w-0 flex-1 flex-col gap-4 pt-5 sm:pt-8 ' + (groups.length ? 'pb-(--composer-gap)' : 'pb-6')}>
          {canRecover && <ErrorBanner title="配置读取失败" message={manager.error}>
            <Button size="sm" label="重新读取" isDisabled={assistant.busy || manager.loading} onClick={() => assistant.localAction('refresh')} />
            {manager.backupAvailable && <Button size="sm" label="从备份恢复" isDisabled={assistant.busy || manager.loading} onClick={() => assistant.localAction('restoreConfig')} />}
          </ErrorBanner>}
          <ConversationStatus canRecover={canRecover} />
          {groups.length > 0 && <div className="mt-auto flex flex-col gap-5.5 select-text" role="log" aria-label="聊天记录" aria-busy={assistant.generating}>
            {groups.map(messages => <MessageTurn key={messages[0]!.id} {...{ messages, assistant }} approvalId={approval?.id} />)}
          </div>}
          {inlineLocalIds.length > 0 && <div className="flex flex-col gap-3">{inlineLocalIds.map(id =>
            <AssistantActionCard key={id} {...assistant.cards[id]} onSubmit={values => assistant.submit(id, values)} onCancel={() => assistant.cancel(id)} />)}</div>}
          {assistant.waitingForRuntime && <p role="status" className="text-sm text-muted-foreground">正在准备本机助手服务…</p>}
          {assistant.error && <ErrorBanner title="助手未能完成回复" message={assistant.error.message}>
            {assistant.pending && <>
              <Button size="sm" label="重试回复" isDisabled={assistant.busy || !!assistant.modelChange} onClick={() => assistant.retry()} />
              {assistant.pending.input.type === 'message' && <Button size="sm" variant="ghost" label="返回编辑" isDisabled={assistant.busy} onClick={() => assistant.editFailedMessage()} />}
            </>}
          </ErrorBanner>}
        </div>
        {desktop && <div ref={composer} className="pointer-events-none sticky bottom-0 shrink-0 bg-linear-to-b from-transparent to-background to-85% pb-3 sm:pb-4">
          {!atEnd && <div className="pointer-events-auto absolute bottom-full left-1/2 mb-2 -translate-x-1/2">
            <IconButton label="跳到最新消息" tooltip="跳到最新消息" size="sm" icon={<ArrowDown size={16} />} onClick={scrollToLatest} />
          </div>}
          <div className="pointer-events-auto">{approval ? <AssistantApprovalPrompt key={approval.id} requestId={approval.id} {...approval}
            onAllow={assistant.submit} onDeny={assistant.cancel} /> : <AssistantComposer onSend={send} />}</div>
        </div>}
      </div>
    </div>
    {newChatOpen && <AlertDialog isOpen onOpenChange={setNewChatOpen} title="开始新对话？" description="当前对话、操作卡和草稿会被清除。"
      cancelLabel="取消" actionLabel="开始新对话" onAction={() => { setNewChatOpen(false); void assistant.reset() }} />}
    {!settings.open && assistant.modelChange && <AlertDialog isOpen title="模型已切换" onOpenChange={open => { if (!open) assistant.modelChange = undefined }}
      description={'已从 ' + assistant.modelChange.previousModel + ' 切换到 ' + assistant.modelChange.model + '。继续对话会将历史消息、附件和操作结果交给新模型。你也可以开启新对话。'}
      cancelLabel="继续当前对话" actionLabel="开启新对话" onAction={() => assistant.reset(true)} />}
  </section>
}
