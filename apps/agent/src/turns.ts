import { createHash, randomUUID } from 'node:crypto'
import type { MastraDBMessage } from '@mastra/core/agent'
import { AgentController, type Session } from '@mastra/core/agent-controller'
import { InMemoryStore } from '@mastra/core/storage'
import { Memory } from '@mastra/memory'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { assistantActions, parseAssistantToolInput, type AssistantApproval, type AssistantToolInput } from '@multi-awe/shared/assistant'
import { agentToolNames, isAssistantQuestion, type AssistantQuestion, type LocalComputerInput } from '@multi-awe/shared/assistant-local'
import { isTextAttachment, maxAttachmentsPerMessage } from '@multi-awe/shared/assistant-attachments'
import { createAssistant, type AssistantRuntimeOptions } from './agent.ts'
import { approvalLifetimeMs, desktopReview, hasDesktopTarget, localReview, reviewOperation, type ReviewOperation, type UserRequest } from './approvals.ts'
import type { AttachmentModel, createAttachmentStore } from './attachments.ts'
import { desktopResultSchema, desktopToolNames, isDesktopToolName, parseDesktopToolInput } from './desktop-tools.ts'
import { createDesktopWorkspace, desktopWorkspaceTools, workspaceOperation, workspaceOperationFailed } from './workspace.ts'
import type { createTavilySearchTool } from '@mastra/tavily'

const ids = z.array(z.uuid()).max(maxAttachmentsPerMessage).optional()
const message = z.strictObject({ type: z.literal('message'), text: z.string().max(20_000), attachmentIds: ids })
const answerText = z.string().min(1).max(20_000)
const userAnswer = z.strictObject({ question: answerText, answer: z.union([answerText, z.array(answerText).min(1).max(100)]) })
const turnSchema = z.strictObject({
  sessionId: z.uuid(), requestId: z.uuid(), modelId: z.string().trim().min(1).max(240).optional(),
  permission: z.enum(['manual', 'auto', 'full']).optional(),
  reasoningEffort: z.enum(['default', 'enabled', 'low', 'medium', 'high']).optional(),
  history: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().max(200_000), attachmentIds: ids,
    hasToolResult: z.boolean().optional(), userAnswers: z.array(userAnswer).max(16).optional() })).max(500).optional(),
  input: z.discriminatedUnion('type', [
    message, z.strictObject({ type: z.literal('tool-result'), toolCallId: z.string().min(1).max(512), output: desktopResultSchema }),
    z.strictObject({ type: z.literal('retry') }),
  ]),
})
const localDecisionSchema = z.strictObject({
  sessionId: z.uuid(), toolCallId: z.string().min(1).max(512), decision: z.enum(['approve', 'confirm', 'decline', 'status']),
})
const desktopApprovalSchema = z.strictObject({
  sessionId: z.uuid(), toolCallId: z.string().min(1).max(512), confirmed: z.boolean(),
  operation: z.strictObject({ action: z.enum(assistantActions),
    target: z.strictObject({ id: z.string().min(1), name: z.string() }).optional(), parameters: z.record(z.string(), z.json()) }),
})
type Turn = z.infer<typeof turnSchema>
type Selection = Pick<Turn, 'modelId' | 'reasoningEffort'>
type Binding = {
  settings: AttachmentModel & { reasoningEffort?: 'low' | 'medium' | 'high' }
  reasoningDisplay?: 'summary' | 'thinking'
  searchTool: () => ReturnType<typeof createTavilySearchTool>
  reviewProviderOptions?: AssistantRuntimeOptions['providerOptions']
  model: Parameters<typeof createAssistant>[0]
  options: AssistantRuntimeOptions
}
type Attachments = ReturnType<typeof createAttachmentStore>
type Files = Awaited<ReturnType<Attachments['resolveFiles']>>
type Event = { type: 'text'; text: string } | { type: 'tool'; toolCallId: string; input: AssistantToolInput | LocalComputerInput | AssistantQuestion; requiresConfirmation?: boolean; requiresApproval?: boolean; reviewReason?: string; approval?: ToolOutput['approval'] }
  | { type: 'local-result'; toolCallId: string; output: ToolOutput; input?: LocalComputerInput }
  | { type: 'reasoning-summary'; id: string; text: string; kind?: 'thinking' }
  | { type: 'done' } | { type: 'error'; message: string }

// A fetch can disconnect after the desktop has already received a tool request.
// Retrying that request replays the same IDs without starting a second model run.
class TurnStream {
  private lines: Uint8Array[] = []
  private toolLine?: Uint8Array
  private listeners = new Set<ReadableStreamDefaultController<Uint8Array>>()
  private encoder = new TextEncoder()
  complete = false
  toolCallId?: string
  fingerprint?: string
  write(event: Event) {
    if (this.complete) return
    const line = this.encoder.encode(JSON.stringify(event) + '\n')
    if (event.type === 'tool') {
      this.toolCallId = event.toolCallId
      this.toolLine = line
    }
    this.lines.push(line)
    for (const listener of this.listeners) listener.enqueue(line)
  }
  end() {
    if (this.complete) return
    this.complete = true
    for (const listener of this.listeners) listener.close()
    this.listeners.clear()
  }
  response(skipResolvedTool = false) {
    let listener: ReadableStreamDefaultController<Uint8Array>
    return new Response(new ReadableStream<Uint8Array>({
      start: controller => {
        listener = controller
        for (const line of this.lines) if (!skipResolvedTool || line !== this.toolLine) controller.enqueue(line)
        if (this.complete) controller.close()
        else this.listeners.add(controller)
      },
      cancel: () => { this.listeners.delete(listener) },
    }), { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}

type ToolOutput = Omit<z.infer<typeof desktopResultSchema>, 'approval'> & { approval?: AssistantApproval }
type SuspendedCall = {
  kind: 'desktop'; input: AssistantToolInput | AssistantQuestion; runId?: string
  requestId: string; requiresApproval?: boolean; reviewing?: boolean; approval?: AssistantApproval
}
type LocalCall = {
  kind: 'local'; nativeId: string; requestId: string; continuation: TurnStream; entry: NativeToolCall; review?: ReturnType<typeof localReview>
  receipt?: ToolOutput; decision?: Promise<ToolOutput>
}
type PendingCall = SuspendedCall | LocalCall
type NativeToolCall = {
  id: string
  input: LocalComputerInput
  approvalRequested?: boolean
  call?: LocalCall
  approval?: ToolOutput['approval']
  exit?: { success: boolean; exitCode: number; timedOut?: boolean; killed?: boolean }
}
type SummarySpan = { id: string; length: number }
type Conversation = {
  binding: Binding
  controller: AgentController
  workspace: ReturnType<typeof createDesktopWorkspace>
  memory: Memory
  session: Promise<Session>
  runs: Map<string, TurnStream>
  expiredRequests: Set<string>
  pending: Map<string, PendingCall>
  nativeCalls: Map<string, NativeToolCall>
  permission: NonNullable<Turn['permission']>
  localAbort: AbortController
  resumedCalls: Set<string>
  summarySpans: Map<string, SummarySpan | null>
  userRequests: UserRequest[]
  userRequestId?: string
  active?: TurnStream
  needsHistory: boolean
  aborted: boolean
  failed: boolean
  hasResult: boolean
  completedSteps: number
  attachmentGroups: string[][]
}

function createConversation(id: string, binding: Binding, permission: Conversation['permission'], workspace = createDesktopWorkspace()): Conversation {
  const storage = new InMemoryStore({ id })
  const memory = new Memory({ storage, options: { lastMessages: 500, generateTitle: false, semanticRecall: false } })
  const agent = createAssistant(context => {
    const model = record.binding.model
    return typeof model === 'function' ? model(context) : model
  }, () => record.binding.options, {
    searchTool: () => record.binding.searchTool(),
    stepComplete: () => {
      record.completedSteps++
      const limit = record.binding.options.maxSteps
      return limit !== undefined && record.completedSteps >= limit
    },
  })
  const controller = new AgentController({
    id: 'multi-awe', resourceId: id, agent, memory, storage, workspace,
    modes: [
      { id: 'desktop', defaultModelId: binding.settings.model, metadata: { default: true } },
      { id: 'summary', availableTools: [] },
    ],
    disableBuiltinTools: ['submit_plan', 'task_write', 'task_update', 'task_complete', 'task_check', 'subagent'],
  })
  const record: Conversation = {
    binding, controller, workspace, memory, runs: new Map(), expiredRequests: new Set(), pending: new Map(), nativeCalls: new Map(),
    permission, localAbort: new AbortController(), resumedCalls: new Set(), summarySpans: new Map(),
    needsHistory: true, aborted: false, failed: false, hasResult: false, completedSteps: 0, attachmentGroups: [], userRequests: [],
    session: controller.init().then(async () => {
      const session = await controller.createSession({ id, resourceId: id })
      for (const toolName of [...desktopWorkspaceTools, ...desktopToolNames, ...agentToolNames.filter(name => name !== 'multiAwe')]) {
        await session.permissions.setForTool({ toolName, policy: 'ask' })
      }
      return session
    }),
  }
  return record
}

async function closeConversation(record: Conversation) {
  record.aborted = true
  record.localAbort.abort()
  record.pending.clear()
  try {
    await (await record.session).abort()
  } finally {
    await Promise.all([record.workspace.stop(), record.controller.destroy()])
  }
}

async function restoreHistory(record: Conversation, session: Session, history: NonNullable<Turn['history']>, attachments: Attachments, id: string) {
  if (!history.length) return
  const threadId = await session.thread.ensureId()
  const messages: MastraDBMessage[] = []
  const start = Date.now() - history.length
  for (const item of history) {
    const parts: MastraDBMessage['content']['parts'] = [{ type: 'text', text: item.text }]
    const files = await attachments.resolveFiles(id, item.attachmentIds ?? [], record.binding.settings)
    for (const file of files) {
      if (isTextAttachment(file.mediaType)) {
        parts.push({ type: 'text', text: '[附件 ' + file.filename + ']\n' + file.data })
      } else parts.push({ type: 'file', mimeType: file.mediaType, data: file.data })
    }
    messages.push({ id: randomUUID(), role: item.role, createdAt: new Date(start + messages.length), threadId, resourceId: id, content: { format: 2, parts } })
  }
  await record.memory.saveMessages({ messages })
  record.attachmentGroups = history.flatMap(item => item.attachmentIds?.length ? [item.attachmentIds] : [])
  for (const item of history) {
    if (item.role === 'user') record.userRequests.push({ text: item.text, answers: [] })
    else if (item.userAnswers) record.userRequests.at(-1)?.answers.push(...item.userAnswers)
  }
  record.userRequests = record.userRequests.slice(-8)
  for (const request of record.userRequests) request.answers = request.answers.slice(-16)
}

function needsConfirmation(record: Conversation, review: ReviewOperation) {
  return review.risk.level !== 'low' || !record.userRequests.at(-1)?.text.trim()
}

async function automaticApproval(record: Conversation, review: ReviewOperation, toolCallId: string, requestId: string, confirmedAt?: number) {
  const signal = record.localAbort.signal
  const current = record.userRequests.at(-1)
  const issuedAt = confirmedAt ?? Date.now()
  const expiresAt = issuedAt + approvalLifetimeMs
  const verdict = await reviewOperation(record.binding, {
    ...review, userRequest: current?.text ?? '', userAnswers: current?.answers ?? [],
    previousRequests: record.userRequests.slice(0, -1),
    authorization: { source: confirmedAt === undefined ? 'request' : 'confirmation', toolCallId, issuedAt, expiresAt, remainingUses: 1, confirmedAt },
  }, signal)
  const expired = Date.now() >= expiresAt || signal.aborted
  const approval: AssistantApproval = {
    approved: !expired && verdict.decision === 'allow',
    reason: expired ? '本次审批授权已失效。' : verdict.reason,
    audit: { source: expired ? 'host' : 'reviewer', requestId, decidedAt: Date.now(), confirmedAt },
  }
  return { approval, expiresAt }
}

function respondToApproval(session: Session, toolCallId: string, approved: boolean, reason: string) {
  return session.respondToToolApproval({ toolCallId, decision: approved ? 'approve' : 'decline',
    ...(!approved && { declineContext: { reason, message: reason } }) })
}

async function resolveLocalCall(record: Conversation, call: LocalCall, decision: Exclude<z.infer<typeof localDecisionSchema>['decision'], 'status'>): Promise<ToolOutput> {
  const signal = record.localAbort.signal
  const confirmedAt = Date.now()
  let receipt: ToolOutput = decision === 'decline'
    ? { status: 'cancelled', message: '用户已取消本机操作。' }
    : { status: 'pending', message: '已批准，等待 Mastra 返回执行结果。' }
  if (decision === 'confirm' && call.review) {
    const { approval } = await automaticApproval(record, call.review, call.entry.id, call.requestId, confirmedAt)
    call.entry.approval = approval
    if (!approval.approved) receipt = { status: 'cancelled', message: approval.reason, approval }
  } else {
    call.entry.approval = { approved: decision === 'confirm', reason: receipt.message,
      audit: { source: 'user', requestId: call.requestId, decidedAt: confirmedAt, confirmedAt } }
  }
  const session = await record.session
  if (signal.aborted || record.pending.get(call.entry.id) !== call) return { status: 'cancelled', message: '本机操作已停止。' }
  const response = respondToApproval(session, call.nativeId, receipt.status !== 'cancelled', receipt.message)
  if (!response.accepted) throw new HTTPException(409, { message: 'Mastra 已结束本次审批。' })
  call.receipt = { ...receipt, approval: call.entry.approval }
  return call.receipt
}

export function createTurnRoutes(resolve: (selection: Selection) => Binding, attachments: Attachments) {
  const routes = new Hono()
  const conversations = new Map<string, Conversation>()
  routes.use('*', bodyLimit({ maxSize: 2_097_152 }))
  routes.post('/desktop', async c => {
    const input = desktopApprovalSchema.safeParse(await c.req.json().catch(() => null)).data
    if (!input) return c.json({ error: '桌面操作的审批参数无效。' }, 400)
    const record = conversations.get(input.sessionId)
    const call = record?.pending.get(input.toolCallId)
    if (!record || record.aborted || call?.kind !== 'desktop' || !call.requiresApproval || isAssistantQuestion(call.input)) {
      return c.json({ code: 'TOOL_CONTEXT_LOST', error: '桌面操作已结束或已失效。' }, 409)
    }
    const operation = input.operation
    if (call.input.action !== operation.action || !hasDesktopTarget(operation, call.input)) {
      return c.json({ error: '桌面操作的动作或目标与待审批调用不一致。' }, 400)
    }
    if (call.reviewing || call.approval) return c.json({ error: '本次桌面操作的审批已提交。' }, 409)
    const automatic = record.permission === 'auto'
    const review = desktopReview(operation, call.input)
    if (!input.confirmed && (!automatic || needsConfirmation(record, review))) {
      return c.json({ decision: 'confirm', reason: review.risk.effect })
    }
    call.reviewing = true
    const signal = record.localAbort.signal
    const now = Date.now()
    const confirmedAt = input.confirmed ? now : undefined
    try {
      const { approval, expiresAt }: { approval: AssistantApproval; expiresAt: number } = automatic
        ? await automaticApproval(record, review, input.toolCallId, call.requestId, confirmedAt)
        : { approval: { approved: true, reason: '用户已确认本次桌面操作。',
          audit: { source: 'user' as const, requestId: call.requestId, decidedAt: now, confirmedAt } }, expiresAt: now + approvalLifetimeMs }
      if (signal.aborted || record.pending.get(input.toolCallId) !== call) {
        return c.json({ code: 'TOOL_CONTEXT_LOST', error: '桌面操作已结束或已失效。' }, 409)
      }
      if (approval.audit) approval.audit.operation = operation
      call.approval = approval
      return c.json({ decision: approval.approved ? 'allow' : 'deny', approval, expiresAt })
    } finally {
      call.reviewing = false
    }
  })
  routes.post('/local', async c => {
    const input = localDecisionSchema.safeParse(await c.req.json().catch(() => null)).data
    if (!input) return c.json({ error: '本机操作的审批参数无效。' }, 400)
    const record = conversations.get(input.sessionId)
    const call = record?.pending.get(input.toolCallId)
    if (!record || record.aborted || call?.kind !== 'local') return c.json({ code: 'TOOL_CONTEXT_LOST', error: '本机操作已结束或已失效。' }, 409)
    if (!call.decision) {
      if (input.decision === 'status') return c.json({ code: 'LOCAL_DECISION_MISSING', error: '本机操作正在等待审批。' }, 409)
      if (input.decision === 'approve') {
        return c.json({ error: '此操作需要用户明确确认。' }, 403)
      }
      call.decision = resolveLocalCall(record, call, input.decision)
    }
    return c.json(await call.decision)
  })
  routes.post('/abort', async c => {
    const id = z.strictObject({ sessionId: z.uuid() }).safeParse(await c.req.json().catch(() => null)).data?.sessionId
    if (!id) return c.json({ error: '会话标识无效。' }, 400)
    const record = conversations.get(id)
    if (record) {
      record.aborted = true
      record.localAbort.abort()
      record.pending.clear()
      await (await record.session).abort()
    }
    return c.json({ ok: true })
  })
  routes.post('/reset', async c => {
    const id = z.strictObject({ sessionId: z.uuid() }).safeParse(await c.req.json().catch(() => null)).data?.sessionId
    if (!id) return c.json({ error: '会话标识无效。' }, 400)
    const record = conversations.get(id)
    if (record) {
      conversations.delete(id)
      await closeConversation(record)
    }
    return c.json({ ok: true })
  })
  routes.post('/', async c => {
    const turn = turnSchema.safeParse(await c.req.json().catch(() => null)).data
    if (!turn) return c.json({ error: '会话请求的参数或历史消息无效。' }, 400)
    let record = conversations.get(turn.sessionId)
    const fingerprint = createHash('sha256').update(JSON.stringify([turn.input, turn.modelId, turn.reasoningEffort, turn.permission])).digest('hex')
    const previous = record?.runs.get(turn.requestId)
    if (previous) {
      if (previous.fingerprint !== fingerprint) return c.json({ error: '请求标识已用于其他操作。' }, 409)
      return previous.response(!!previous.toolCallId && !record!.pending.has(previous.toolCallId))
    }
    if (record?.expiredRequests.has(turn.requestId)) return c.json({ error: '本次请求已结束且已过重连期限。' }, 409)
    if (record?.active) return c.json({ code: 'SESSION_BUSY', error: '当前会话正在生成。' }, 409)
    let continuation: TurnStream | undefined
    if (turn.input.type === 'tool-result') {
      const call = record?.pending.get(turn.input.toolCallId)
      if (!call) return c.json({ code: 'TOOL_CONTEXT_LOST', error: '待处理的工具调用已结束或服务已重启。' }, 409)
      if (turn.permission && turn.permission !== record!.permission) return c.json({ error: '续接操作须沿用原消息的权限。' }, 409)
      if (call.kind === 'desktop' && call.requiresApproval && !call.approval?.approved &&
          ['ok', 'pending'].includes(turn.input.output.status)) {
        return c.json({ error: '请先审批桌面操作的最终参数。' }, 409)
      }
      if (call.kind === 'desktop' && isAssistantQuestion(call.input) && turn.input.output.status === 'ok') {
        const answer = turn.input.output.data
        const choices = call.input.options?.map(option => option.label) ?? []
        const valid = call.input.selectionMode === 'multi_select'
          ? Array.isArray(answer) && answer.length && new Set(answer).size === answer.length && answer.every(value => choices.includes(value))
          : typeof answer === 'string' && answer.trim() && (!choices.length || choices.includes(answer))
        if (!valid) return c.json({ error: '请填写或选择有效的回答。' }, 400)
      }
      if (call.kind === 'local') {
        if (!call.receipt) return c.json({ error: '请先审批本机操作。' }, 409)
        continuation = call.continuation
        record!.pending.delete(turn.input.toolCallId)
      }
    }
    if (turn.input.type !== 'tool-result' && record?.pending.size) return c.json({ error: '请先完成对话中的操作。' }, 409)
    if (turn.input.type === 'retry' && record && !record.failed) return c.json({ error: '没有可重试的回复。' }, 409)
    if (turn.input.type === 'message' && !turn.input.text.trim() && !turn.input.attachmentIds?.length) return c.json({ error: '请填写消息或添加附件。' }, 400)
    const binding = turn.input.type === 'tool-result' ? record!.binding : resolve(turn)
    const history = turn.history ?? []
    let newInput = turn.input.type === 'message' ? turn.input : undefined
    let summaryOnly = false
    if (turn.input.type === 'retry') {
      const index = history.map(item => item.role).lastIndexOf('user')
      const last = history[index]
      if (!last) return c.json({ error: '缺少要重试的用户消息。' }, 400)
      summaryOnly = !!record?.hasResult || history.slice(index + 1).some(item => item.hasToolResult)
      newInput = summaryOnly ? { type: 'message', text: '依据已执行操作的结果继续回答原始问题。' }
        : { type: 'message', text: last.text, attachmentIds: last.attachmentIds }
      if (!summaryOnly) history.splice(index)
      if (record) {
        void record.controller.destroy().catch(() => undefined)
        const replacement = createConversation(turn.sessionId, binding, record.permission, record.workspace)
        replacement.runs = record.runs
        replacement.expiredRequests = record.expiredRequests
        conversations.set(turn.sessionId, replacement)
        record = replacement
      }
    }
    if (!record) {
      if (conversations.size >= 24) {
        const oldest = [...conversations].find(([, item]) => !item.active && !item.pending.size)
        if (!oldest) return c.json({ error: '本机有过多未完成的会话。' }, 409)
        conversations.delete(oldest[0])
        void closeConversation(oldest[1]).catch(() => undefined)
      }
      record = createConversation(turn.sessionId, binding, turn.permission ?? 'manual')
      conversations.set(turn.sessionId, record)
    }
    const priorBinding = record.binding
    const checkHistory = !record.needsHistory && (binding.settings.model !== priorBinding.settings.model ||
      binding.settings.api !== priorBinding.settings.api || binding.settings.baseUrl !== priorBinding.settings.baseUrl)
    record.binding = binding
    if (record.localAbort.signal.aborted) record.localAbort = new AbortController()
    record.aborted = false
    const run = continuation ?? new TurnStream()
    run.fingerprint = fingerprint
    record.active = run.complete ? undefined : run
    record.runs.set(turn.requestId, run)
    if (record.runs.size > 64) {
      const oldest = record.runs.keys().next().value!
      record.expiredRequests.add(oldest)
      record.runs.delete(oldest)
    }
    if (continuation) return run.response()
    let files: Files
    try {
      const session = await record.session
      if (record.needsHistory) {
        await restoreHistory(record, session, history, attachments, turn.sessionId)
        record.needsHistory = false
      } else if (checkHistory) {
        for (const group of record.attachmentGroups) await attachments.resolveFiles(turn.sessionId, group, binding.settings)
      }
      files = await attachments.resolveFiles(turn.sessionId, newInput?.attachmentIds ?? [], binding.settings)
    } catch (error) {
      record.binding = priorBinding
      record.active = undefined
      record.runs.delete(turn.requestId)
      run.write({ type: 'error', message: error instanceof HTTPException ? error.message : '无法准备对话。' })
      run.end()
      throw error
    }
    void executeTurn(record, turn, run, newInput, files, summaryOnly)
    return run.response()
  })
  return { routes, async close() {
    const records = [...conversations.values()]
    conversations.clear()
    await Promise.allSettled(records.map(closeConversation))
  } }
}

async function executeTurn(record: Conversation, turn: Turn, run: TurnStream, input: z.infer<typeof message> | undefined, files: Files, summaryOnly: boolean) {
  let unsubscribe: (() => void) | undefined
  const nativeCalls = record.nativeCalls
  function finishUnreportedCalls() {
    for (const { id, call, input, approval } of nativeCalls.values()) {
      const output: ToolOutput = (!call || call.receipt?.status === 'pending')
        ? { status: 'error', message: '执行已中断，未收到工具结果。请核对本机状态。', approval }
        : call.receipt ?? { status: 'cancelled', message: '本机操作已取消。' }
      run.write({ type: 'local-result', toolCallId: id, output, input: call ? undefined : input })
      record.hasResult = true
    }
    nativeCalls.clear()
  }
  try {
    const session = await record.session
    const { reasoningDisplay } = record.binding
    const assistantIds = new Set<string>()
    const interrupted = new Map<string, SuspendedCall>()
    let streamFailed = false
    let reachedSuspension!: () => void
    const suspended = new Promise<void>(resolve => { reachedSuspension = resolve })
    let resumeAtApproval = false
    let finishResume!: () => void
    const resumedRunEnded = new Promise<void>(resolve => { finishResume = resolve })
    function collectSuspension(event: { toolName: string; toolCallId: string; runId?: string; suspendPayload: unknown }) {
      if (record.resumedCalls.has(JSON.stringify([event.runId, event.toolCallId]))) return
      let input: AssistantToolInput | AssistantQuestion
      if (event.toolName === 'ask_user' && isAssistantQuestion(event.suspendPayload)) {
        input = event.suspendPayload
      } else if (isDesktopToolName(event.toolName)) {
        const operation = parseAssistantToolInput(event.suspendPayload)
        if (!operation) return
        input = operation
      } else return
      // Authorization and the native suspension are separate: the latter collects the answer or desktop result.
      const entry = nativeCalls.get(event.toolCallId)
      if (!interrupted.has(event.toolCallId) && !record.pending.has(event.toolCallId)) {
        interrupted.set(event.toolCallId, { kind: 'desktop', input,
          runId: event.runId, approval: entry?.approval, requestId: record.userRequestId ?? turn.requestId,
          requiresApproval: isDesktopToolName(event.toolName) && record.permission !== 'full' || undefined })
      }
      if (entry) {
        nativeCalls.delete(event.toolCallId)
        if (entry.call) run.write({ type: 'local-result', toolCallId: entry.id,
          output: { status: 'ok', message: '已允许调用工具。', approval: entry.approval } })
      }
    }
    async function requestApproval(event: { toolCallId: string; toolName: string }, entry: NativeToolCall) {
      const requestId = record.userRequestId ?? turn.requestId
      const review = record.permission === 'auto' ? localReview(event.toolName, entry.input) : undefined
      if (review) entry.input = review.operation
      if (review && !needsConfirmation(record, review)) {
        const signal = record.localAbort.signal
        const { approval } = await automaticApproval(record, review, entry.id, requestId)
        if (signal.aborted || nativeCalls.get(event.toolCallId) !== entry) return
        entry.approval = approval
        if (!respondToApproval(session, event.toolCallId, approval.approved, approval.reason).accepted) {
          throw new Error('Mastra 已结束本次审批。')
        }
        return
      }
      const call: LocalCall = { kind: 'local', nativeId: event.toolCallId, requestId, continuation: new TurnStream(), entry, review }
      entry.call = call
      record.pending.set(entry.id, call)
      run.write({ type: 'tool', toolCallId: entry.id, input: entry.input,
        requiresConfirmation: true, reviewReason: review?.risk.effect })
      run.write({ type: 'done' })
      run.end()
      if (record.active === run) record.active = undefined
      run = call.continuation
    }
    function emitSummary(span: SummarySpan, text: string) {
      if (!text) return
      span.length += text.length
      run.write({ type: 'reasoning-summary', id: span.id, text, kind: reasoningDisplay === 'thinking' ? 'thinking' : undefined })
    }
    function collectSummaryPart(key: string, part: MastraDBMessage['content']['parts'][number]) {
      if (!reasoningDisplay || part.type !== 'reasoning') return
      if (part.details?.some(detail => detail.type === 'redacted')) {
        record.summarySpans.set(key, null)
        return
      }
      let span = record.summarySpans.get(key)
      if (span === null) return
      if (!span) {
        span = { id: randomUUID(), length: 0 }
        record.summarySpans.set(key, span)
      }
      // Mastra can deliver the first text in a whole part, and later repeat it
      // in a snapshot. Stream just its new suffix, never signatures or metadata.
      emitSummary(span, part.reasoning.slice(span.length))
    }
    unsubscribe = session.subscribe(event => {
      if (event.type === 'message_start' && event.message.role === 'assistant') {
        assistantIds.add(event.message.id)
        event.message.content.parts.forEach((part, index) => collectSummaryPart(event.message.id + ':' + index, part))
      }
      if (event.type === 'message_update' && assistantIds.has(event.id)) {
        const update = event.event
        if (update.type === 'text-delta') run.write({ type: 'text', text: update.delta })
        if (update.type === 'part') collectSummaryPart(event.id + ':' + update.index, update.part)
        if (update.type === 'reasoning-delta' && reasoningDisplay) {
          const span = record.summarySpans.get(event.id + ':' + update.index)
          if (span) emitSummary(span, update.delta)
        }
      }
      if (event.type === 'tool_suspended') collectSuspension(event)
      if (event.type === 'tool_start' || event.type === 'tool_approval_required') {
        const { toolName, args } = event
        const desktop = isDesktopToolName(toolName)
        if (event.type === 'tool_start' && (desktop || toolName === 'ask_user')) return
        if (desktop && event.type === 'tool_approval_required') {
          // The Mastra tool only collects a desktop suspension. Native execution has its own approval.
          const valid = !record.aborted && !!parseDesktopToolInput(toolName, args)
          respondToApproval(session, event.toolCallId, valid, '桌面操作参数无效。')
          return
        }
        const input = workspaceOperation(toolName, args, record.workspace.filesystem)
        if (!input || record.aborted) {
          if (event.type === 'tool_approval_required') session.respondToToolApproval({ toolCallId: event.toolCallId, decision: 'decline' })
          return
        }
        let entry = nativeCalls.get(event.toolCallId)
        if (!entry) {
          entry = { id: randomUUID(), input }
          nativeCalls.set(event.toolCallId, entry)
        }
        if (event.type === 'tool_approval_required' && !entry.approvalRequested) {
          entry.approvalRequested = true
          resumeAtApproval = true
          void requestApproval(event, entry).catch(() => { if (!record.aborted) void session.abort() })
        }
      }
      if (event.type === 'command_exit') {
        const entry = nativeCalls.get(event.toolCallId)
        if (entry) entry.exit = event
      }
      if (event.type === 'tool_end') {
        const entry = nativeCalls.get(event.toolCallId)
        if (entry) {
          const { call, id } = entry
          // Reading or stopping a process can report its exit code too. That
          // code describes the observed process, not whether this tool worked.
          const exit = entry.input.action === 'runCommand' && !entry.input.background ? entry.exit : undefined
          const failed = event.isError || exit?.success === false || workspaceOperationFailed(entry.input, event.result)
          const cancelled = event.denied || (record.aborted && exit?.killed && !exit.timedOut)
          const missingSearchKey = entry.input.action === 'agentTool' && entry.input.tool === 'web_search'
            && typeof event.result === 'string' && event.result.includes('Tavily API key is required')
          const output: ToolOutput = call?.receipt?.status === 'cancelled' ? { ...call.receipt, approval: entry.approval } : {
            status: cancelled ? 'cancelled' : failed ? 'error' : 'ok',
            message: cancelled ? entry.approval?.reason ?? '本机操作已取消。' : exit?.timedOut ? '命令执行超时。'
              : exit ? '命令退出码 ' + exit.exitCode : missingSearchKey ? '请在「设置 → 助手 → 网页搜索」填写 Tavily API 密钥。'
              : failed ? '工具执行失败。' : '工具已完成。',
            data: event.result, approval: entry.approval,
          }
          run.write({ type: 'local-result', toolCallId: id, output, input: call ? undefined : entry.input })
          record.hasResult = true
          nativeCalls.delete(event.toolCallId)
        }
      }
      if (event.type === 'agent_end' || event.type === 'error') finishResume()
      if ((event.type === 'agent_end' || (event.type === 'agent_start' && turn.input.type === 'tool-result')) &&
          !nativeCalls.size && (interrupted.size || [...record.pending.values()].some(call => call.kind === 'desktop'))) reachedSuspension()
      if (event.type === 'error' || (event.type === 'agent_end' && event.reason === 'error')) streamFailed = true
    })
    if (turn.input.type === 'tool-result') {
      const call = record.pending.get(turn.input.toolCallId)
      if (call?.kind !== 'desktop') throw new Error('桌面操作已结束。')
      record.hasResult = true
      record.pending.delete(turn.input.toolCallId)
      // A step may contain two calls. The first resume can wait for the second
      // suspension to be answered; yield it to the desktop as soon as it parks.
      const toolCallId = turn.input.toolCallId
      record.resumedCalls.add(JSON.stringify([call.runId, toolCallId]))
      // Other calls in the same step may have parked while the user was viewing
      // the first card, between our HTTP stream subscriptions.
      for (const entry of session.displayState.get().pendingSuspensions.values()) collectSuspension(entry)
      if (isAssistantQuestion(call.input) && turn.input.output.status === 'ok') {
        const answer = userAnswer.safeParse({ question: call.input.question, answer: turn.input.output.data }).data
        const request = record.userRequests.at(-1)
        if (request && answer) request.answers = [...request.answers, answer].slice(-16)
      }
      const resumeData = isAssistantQuestion(call.input)
        ? (turn.input.output.status === 'cancelled' ? '用户跳过了这个问题。' : turn.input.output.data)
        : { ...turn.input.output, approval: call.approval }
      await Promise.race([session.respondToToolSuspension({ toolCallId, runId: call.runId, resumeData }), suspended])
      // A desktop resume resolves as soon as Mastra reaches an approval gate.
      // Keep observing until its command and the subsequent model reply finish.
      if (resumeAtApproval && !interrupted.size) await resumedRunEnded
    } else if (input) {
      const binding = record.binding
      const effort = binding.settings.reasoningEffort
      record.hasResult = summaryOnly
      record.completedSteps = 0
      const modeId = summaryOnly ? 'summary' : 'desktop'
      if (session.mode.get() !== modeId) await session.mode.switch({ modeId })
      if (!effort) await session.state.set({ thinkingLevel: undefined })
      await session.model.switch(binding.settings.model, { thinkingLevel: effort })
      if (!summaryOnly) {
        record.userRequests = [...record.userRequests, { text: input.text, answers: [] }].slice(-8)
        record.userRequestId = turn.requestId
      }
      record.resumedCalls.clear()
      record.summarySpans.clear()
      if (turn.input.type === 'message') record.permission = turn.permission ?? 'manual'
      await session.state.set({ yolo: record.permission === 'full' })
      if (input.attachmentIds?.length) record.attachmentGroups.push(input.attachmentIds)
      if (!record.aborted) await session.sendMessage({ content: input.text, files: files.map(file => {
        // Preserve literal text files that themselves begin with a base64 data URI.
        if (!isTextAttachment(file.mediaType) || !file.data.startsWith('data:')) return file
        return { ...file, data: 'data:' + file.mediaType + ';base64,' + Buffer.from(file.data).toString('base64') }
      }), untilIdle: false })
    }
    if (streamFailed && !record.aborted) throw new Error('模型请求失败。')
    if (!record.aborted) {
      for (const [toolCallId, call] of interrupted) record.pending.set(toolCallId, call)
      const next = [...record.pending].find((entry): entry is [string, SuspendedCall] => entry[1].kind === 'desktop')
      if (next) {
        const [toolCallId, call] = next
        run.write({ type: 'tool', toolCallId, input: call.input, approval: call.approval, requiresApproval: call.requiresApproval })
      }
    }
    if (record.aborted || ![...record.pending.values()].some(call => call.kind === 'desktop')) finishUnreportedCalls()
    record.failed = false
    run.write({ type: 'done' })
  } catch (error) {
    record.failed = true
    finishUnreportedCalls()
    // Already approved calls can reconnect to the buffered result or error.
    for (const [id, call] of record.pending) if (call.kind === 'desktop' || !call.receipt) record.pending.delete(id)
    run.write({ type: 'error', message: error instanceof HTTPException ? error.message : '助手请求失败，请检查模型配置和网络后重试。' })
  } finally {
    unsubscribe?.()
    if (record.active === run) record.active = undefined
    run.end()
  }
}
