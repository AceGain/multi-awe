import { assistantApprovalSchema, type AssistantToolInput } from '@multi-awe/shared/assistant'
import { isLocalComputerInput, questionSchema, type AssistantQuestion, type LocalComputerInput } from '@multi-awe/shared/assistant-local'
import type { AssistantToolOutput } from './assistant-actions'
import type { AssistantAttachment } from './assistant-attachments'
import * as v from 'valibot'
import { translate as t } from '../i18n/index.ts'

export type Effort = 'default' | 'low' | 'medium' | 'high' | 'enabled'
export type PermissionMode = 'manual' | 'auto' | 'full'
export type LocalDecision = 'approve' | 'confirm' | 'decline'
export type LocalRequest = { input: LocalComputerInput; decision?: LocalDecision; reviewReason?: string }
type ReasoningSummary = { type: 'reasoning-summary'; id: string; text: string; kind?: 'thinking' }
export type MessagePart =
  | { type: 'text'; text: string }
  | ReasoningSummary
  | { type: 'attachment'; file: AssistantAttachment }
  | { type: 'tool'; toolCallId: string; output?: AssistantToolOutput; local?: LocalRequest; question?: AssistantQuestion; approval?: AssistantToolOutput['approval'] }
export type Message = {
  id: string
  role: 'user' | 'assistant'
  createdAt?: number
  /** Null for an unfinished reply. Earlier snapshots omit the end time. */
  endedAt?: number | null
  parts: MessagePart[]
}

export type TurnInput =
  | { type: 'message'; text: string; attachmentIds: string[] }
  | { type: 'tool-result'; toolCallId: string; output: AssistantToolOutput }
  | { type: 'retry' }
export type PendingTurn = {
  requestId: string
  responseId: string
  /** Only send messages preceding this request when rebuilding the server session. */
  historyEnd: string | undefined
  input: TurnInput
  modelId?: string
  reasoningEffort: Effort
  permission?: PermissionMode
  retryGeneration?: boolean
  dispatched?: boolean
}
export type Conversation = {
  sessionId: string
  messages: Message[]
  draft: string
  attachments: AssistantAttachment[]
  modelId?: string
  providerKey?: string
  effort?: Effort
  permission: PermissionMode
  pending?: PendingTurn
}
const storageKey = 'multi-awe.assistant.session.v2'
const legacyKey = 'multi-awe.assistant.session.v1'
const uuid = v.pipe(v.string(), v.uuid())
const nonempty = v.pipe(v.string(), v.nonEmpty())
const effort = v.picklist(['default', 'low', 'medium', 'high', 'enabled'])
const file = v.object({
  id: uuid, name: nonempty, mediaType: nonempty, size: v.pipe(v.number(), v.integer(), v.minValue(1)),
})
const approval = assistantApprovalSchema
const toolOutput = v.object({
  status: v.picklist(['ok', 'pending', 'error', 'cancelled']), message: v.string(), data: v.optional(v.unknown()),
  approval: v.optional(approval),
})
export function parseLocalOutput(value: unknown): AssistantToolOutput {
  const parsed = v.safeParse(toolOutput, value)
  if (!parsed.success) throw new Error(t('assistant.invalidLocalResult'))
  return parsed.output
}
const localRequest = v.object({
  input: v.custom<LocalComputerInput>(isLocalComputerInput), reviewReason: v.optional(v.string()),
  decision: v.optional(v.picklist(['approve', 'confirm', 'decline'])),
})
const messagePart = v.variant('type', [
  v.object({ type: v.literal('text'), text: v.string() }),
  v.object({ type: v.literal('reasoning-summary'), id: nonempty, text: nonempty, kind: v.optional(v.literal('thinking')) }),
  v.object({ type: v.literal('attachment'), file }),
  v.object({ type: v.literal('tool'), toolCallId: nonempty, output: v.optional(toolOutput), local: v.optional(localRequest), question: v.optional(questionSchema), approval: v.optional(approval) }),
])
const messageTimestamp = v.pipe(v.number(), v.integer(), v.check(value => Number.isFinite(new Date(value).getTime())))
const storedMessage = v.object({
  id: nonempty, role: v.picklist(['user', 'assistant']), parts: v.array(v.unknown()),
  createdAt: v.fallback(v.optional(messageTimestamp), undefined),
  endedAt: v.fallback(v.nullish(messageTimestamp), undefined),
})
const pendingTurn = v.object({
  requestId: uuid, responseId: uuid, historyEnd: v.optional(nonempty), modelId: v.optional(nonempty),
  reasoningEffort: effort, permission: v.optional(v.picklist(['manual', 'auto', 'full'])),
  retryGeneration: v.optional(v.boolean()), dispatched: v.optional(v.boolean()),
  input: v.variant('type', [
    v.object({ type: v.literal('message'), text: v.string(), attachmentIds: v.array(uuid) }),
    v.object({ type: v.literal('tool-result'), toolCallId: nonempty, output: toolOutput }),
    v.object({ type: v.literal('retry') }),
  ]),
})

export function newConversation(): Conversation {
  return { sessionId: crypto.randomUUID(), messages: [], draft: '', attachments: [], permission: 'manual' }
}

function legacyMessages(value: unknown): Message[] {
  if (!Array.isArray(value)) return []
  const messages: Message[] = []
  for (const item of value.slice(-500)) {
    if (!item || !['user', 'assistant'].includes(item.role) || !Array.isArray(item.parts)) continue
    const parts: MessagePart[] = []
    for (const part of item.parts) {
      if (part?.type === 'text' && typeof part.text === 'string') parts.push({ type: 'text', text: part.text })
      if (part?.type !== 'tool-multiAwe' && !(part?.type === 'dynamic-tool' && part.toolName === 'multiAwe')) continue
      if (typeof part.toolCallId !== 'string') continue
      const output = part.output && typeof part.output.message === 'string' && ['ok', 'pending', 'error', 'cancelled'].includes(part.output.status)
        ? part.output : { status: 'cancelled', message: t('assistant.oldActionEnded') }
      parts.push({ type: 'tool', toolCallId: part.toolCallId, output })
    }
    if (parts.length) messages.push({ id: item.id || crypto.randomUUID(), role: item.role, parts })
  }
  return messages
}

function storedValue(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* An unreadable session should not prevent the assistant opening. */ }
}

function restoreConversation(saved: Record<string, unknown>): Conversation {
  const session = newConversation()
  const validId = v.safeParse(uuid, saved.sessionId)
  if (validId.success) session.sessionId = validId.output
  if (typeof saved.draft === 'string') session.draft = saved.draft
  if (typeof saved.modelId === 'string') session.modelId = saved.modelId
  if (typeof saved.providerKey === 'string') session.providerKey = saved.providerKey
  if (v.is(effort, saved.effort)) session.effort = saved.effort
  if (validId.success && (saved.permission === 'auto' || saved.permission === 'full')) session.permission = saved.permission
  for (const item of Array.isArray(saved.messages) ? saved.messages.slice(-500) : []) {
    const parsed = v.safeParse(storedMessage, item)
    if (!parsed.success) continue
    const parts: MessagePart[] = []
    for (const part of parsed.output.parts) {
      const result = v.safeParse(messagePart, part)
      if (!result.success || (!validId.success && result.output.type === 'attachment')) continue
      if (result.output.type === 'reasoning-summary' && parsed.output.role !== 'assistant') continue
      parts.push(result.output)
    }
    session.messages.push({ ...parsed.output, parts })
  }
  if (validId.success) {
    for (const item of Array.isArray(saved.attachments) ? saved.attachments : []) {
      const parsed = v.safeParse(file, item)
      if (parsed.success) session.attachments.push(parsed.output)
    }
    const parsed = v.safeParse(pendingTurn, saved.pending)
    if (parsed.success) {
      const { input } = parsed.output
      const knownTool = input.type !== 'tool-result' || session.messages.some(message =>
        message.parts.some(part => part.type === 'tool' && part.toolCallId === input.toolCallId && part.output))
      if (knownTool) session.pending = { ...parsed.output, historyEnd: parsed.output.historyEnd }
    }
  }
  return session
}

export function readStoredConversation(): Conversation | undefined {
  const saved = storedValue(storageKey)
  if (saved) return restoreConversation(saved)
  const old = storedValue(legacyKey)
  if (old) return { ...newConversation(), draft: typeof old.draft === 'string' ? old.draft : '', messages: legacyMessages(old.messages) }
}

export function readConversation(): Conversation {
  return readStoredConversation() ?? newConversation()
}

export function deserializeConversation(snapshot: string): Conversation {
  const saved: unknown = JSON.parse(snapshot)
  if (!saved || typeof saved !== 'object' || Array.isArray(saved) || !('sessionId' in saved) || !v.is(uuid, saved.sessionId)) {
    throw new Error(t('assistant.invalidSavedConversation'))
  }
  return restoreConversation(saved as Record<string, unknown>)
}

export function serializeConversation(session: Conversation) {
  const pending = session.pending ? v.parse(pendingTurn, session.pending) : undefined
  return JSON.stringify({ ...session, pending, messages: session.messages.slice(-500) })
}

export function saveConversation(session: Conversation) {
  localStorage.setItem(storageKey, serializeConversation(session))
  localStorage.removeItem(legacyKey)
}

function historyExcerpt(text: string, limit: number) {
  if (text.length <= limit) return text
  const head = Math.floor(limit / 2)
  return text.slice(0, head) + '…' + text.slice(-(limit - head - 1))
}

function historyEntry(message: Message) {
  const text: string[] = []
  const attachmentIds: string[] = []
  const userAnswers: { question: string; answer: string | string[] }[] = []
  let hasToolResult: true | undefined
  for (const part of message.parts) {
    if (part.type === 'attachment') attachmentIds.push(part.file.id)
    if (part.type === 'text') text.push(part.text)
    if (part.type === 'tool' && part.output) {
      hasToolResult = true
      const { approval, ...output } = part.output
      text.push(JSON.stringify({ ...output, approval: approval && { approved: approval.approved, reason: approval.reason } }))
      if (part.question && output.status === 'ok') {
        const answer = output.data
        const validText = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 20_000
        if (validText(part.question.question) && (validText(answer) ||
            Array.isArray(answer) && answer.length > 0 && answer.length <= 100 && answer.every(validText))) {
          userAnswers.push({ question: part.question.question, answer })
        }
      }
    }
  }
  return { role: message.role, text: historyExcerpt(text.join('\n'), 200_000), attachmentIds, hasToolResult,
    userAnswers: userAnswers.length ? userAnswers.slice(-16) : undefined }
}

export function turnHistory(messages: Message[], endId?: string) {
  const end = endId ? messages.findIndex(message => message.id === endId) : -1
  const retained = new Map<number, ReturnType<typeof historyEntry>>()
  // Leave the rest of the 2 MiB request for the new input or incoming desktop result.
  const budget = 1024 * 1024
  let remaining = budget - 2
  const encoder = new TextEncoder()

  function retain(index: number, required = false) {
    if (retained.has(index)) return true
    const entry = historyEntry(messages[index]!)
    if (!entry.text && !entry.attachmentIds.length) return true
    const size = () => encoder.encode(JSON.stringify(entry)).length + 1
    let bytes = size()
    // A retry needs both the last user request and evidence of any completed action.
    // Reserve space for both even for oversized, heavily escaped legacy content.
    while (required && bytes > budget / 2 - 1 && entry.text.length > 5) {
      entry.text = historyExcerpt(entry.text, Math.floor(entry.text.length / 2))
      bytes = size()
    }
    if (bytes > remaining) return false
    remaining -= bytes
    retained.set(index, entry)
    return true
  }

  let latestTool = -1
  for (let i = end; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user') {
      retain(i, true)
      break
    }
    if (latestTool === -1 && message.parts.some(part => part.type === 'tool' && part.output)) latestTool = i
  }
  if (latestTool >= 0) retain(latestTool, true)
  for (let i = end; i >= 0 && retained.size < 500; i--) {
    if (!retain(i)) break
  }
  return [...retained.entries()].sort(([a], [b]) => a - b).map(([, entry]) => entry)
}

export type TurnEvent =
  | { type: 'text'; text: string }
  | ReasoningSummary
  | { type: 'tool'; toolCallId: string; input: AssistantToolInput | LocalComputerInput | AssistantQuestion; requiresConfirmation?: boolean; requiresApproval?: boolean; reviewReason?: string; approval?: AssistantToolOutput['approval'] }
  | { type: 'local-result'; toolCallId: string; output: AssistantToolOutput; input?: LocalComputerInput }
  | { type: 'done' }

export class GenerationError extends Error {}

export async function* turnEvents(response: Response): AsyncGenerator<TurnEvent> {
  if (!response.body) throw new Error(t('assistant.missingStream'))
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.type === 'error') throw new GenerationError(event.message || t('assistant.responseFailed'))
        if (event.type === 'done') { yield { type: 'done' }; return }
        if (event.type === 'text' && typeof event.text === 'string') {
          yield { type: event.type, text: event.text }
        } else if (event.type === 'reasoning-summary' && typeof event.id === 'string' && event.id && typeof event.text === 'string') {
          const part: ReasoningSummary = { type: event.type, id: event.id, text: event.text }
          if (event.kind === 'thinking') part.kind = 'thinking'
          yield part
        } else if (event.type === 'local-result' && typeof event.toolCallId === 'string') {
          yield { type: 'local-result', toolCallId: event.toolCallId, output: parseLocalOutput(event.output),
            input: isLocalComputerInput(event.input) ? event.input : undefined }
        } else if (event.type === 'tool' && typeof event.toolCallId === 'string' && event.input) yield event
        else throw new Error(t('assistant.unknownMessage'))
      }
      if (done) throw new Error(t('assistant.streamInterrupted'))
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
