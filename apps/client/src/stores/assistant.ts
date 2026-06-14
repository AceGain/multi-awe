import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { invoke } from '@tauri-apps/api/core'
import { useChat } from '@ai-sdk/vue'
import { DefaultChatTransport, isToolUIPart, getToolName, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from 'ai'
import type { AssistantAction, AssistantToolInput } from '@multi-awe/shared/assistant'
import { stateLabels } from '@multi-awe/shared'
import { desktop } from '@/services/native'
import {
  prepareAssistantAction, submitAssistantAction, type AssistantPlan, type AssistantToolOutput, type AssistantValue,
} from '@/services/assistant-actions'
import { useManagerStore } from '@/stores/manager'

type AssistantMessage = UIMessage<unknown, Record<string, unknown>, {
  multiAwe: { input: AssistantToolInput; output: AssistantToolOutput }
}>
type Endpoint = { url: string; token: string }
export type AssistantModelSettings = {
  configured: boolean
  model: string
  provider?: string
  providerId?: string
  modelId?: string
  baseUrl?: string
  api?: 'chat' | 'responses'
}
type Result = Extract<AssistantPlan, { kind: 'result' }>
type Card = { busy: boolean; revision: number; plan?: AssistantPlan; error?: string }

function messageFor(error: unknown) {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message
  return '助手请求失败。'
}

function result(status: AssistantToolOutput['status'], message: string): Result {
  return { kind: 'result', output: { status, message } }
}

export const useAssistantStore = defineStore('assistant', () => {
  const manager = useManagerStore()
  const endpoint = shallowRef<Endpoint>()
  const model = shallowRef<AssistantModelSettings>()
  const connectionError = ref('')
  const connecting = ref(false)
  const cards = shallowReactive<Record<string, Card>>(Object.create(null))
  const localIds = ref<string[]>([])
  const continuationError = shallowRef<Error>()
  const unsentOutputs = new Map<string, AssistantToolOutput>()
  const conversation = ref(0)
  const draft = ref('')
  let connection: Promise<void> | undefined
  let lastContinuation: string | undefined

  async function assistantFetch(path: string, init?: RequestInit) {
    const address = endpoint.value
    if (!address) throw new Error('尚未连接助手服务。')
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${address.token}`)
    let response: Response
    try {
      response = await fetch(new URL(path, address.url), { ...init, headers, redirect: 'error' })
    } catch (error) {
      if (init?.signal?.aborted) throw error
      throw new Error('与助手服务的连接已中断，请重新连接。', { cause: error })
    }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined)
      if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') throw new Error(body.error)
      throw new Error(`助手服务请求失败（HTTP ${response.status}）。`)
    }
    return response
  }

  async function readSettings(init?: RequestInit) {
    const response = await assistantFetch('/api/assistant', init)
    const body = await response.json() as Partial<AssistantModelSettings>
    if (typeof body.model !== 'string' || typeof body.configured !== 'boolean') {
      throw new Error('助手服务未返回有效的模型配置。')
    }
    model.value = {
      model: body.model,
      configured: body.configured,
      provider: typeof body.provider === 'string' ? body.provider : undefined,
      providerId: typeof body.providerId === 'string' ? body.providerId : body.provider,
      modelId: typeof body.modelId === 'string' ? body.modelId : undefined,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      api: body.api === 'chat' || body.api === 'responses' ? body.api : undefined,
    }
  }

  async function connect(force = false) {
    if (!desktop || (!force && endpoint.value && model.value)) return
    if (connection) return connection
    connecting.value = true
    connectionError.value = ''
    connection = (async () => {
      try {
        const address = await invoke<Endpoint>('assistant_endpoint')
        const localUrl = new URL(address.url)
        if (localUrl.hostname !== '127.0.0.1' || localUrl.protocol !== 'http:' || !address.token ||
          localUrl.username || localUrl.password) throw new Error('助手服务地址无效。')
        endpoint.value = { url: localUrl.origin, token: address.token }
        await readSettings()
      } catch (error) {
        endpoint.value = undefined
        model.value = undefined
        connectionError.value = messageFor(error)
      } finally {
        connecting.value = false
        connection = undefined
      }
    })()
    return connection
  }

  async function configure(settings: {
    model?: string
    providerId?: string
    modelId?: string
    url?: string
    api?: 'chat' | 'responses'
    apiKey?: string
  }) {
    const previousModel = model.value?.model
    const legacyModel = settings.model?.trim() ?? ''
    const separator = legacyModel.indexOf('/')
    const providerId = settings.providerId?.trim() || (separator > 0 ? legacyModel.slice(0, separator) : '')
    const modelId = settings.modelId?.trim() || (separator > 0 ? legacyModel.slice(separator + 1) : legacyModel)
    const modelName = providerId && modelId ? `${providerId}/${modelId}` : legacyModel
    const baseUrl = settings.url?.trim() || undefined
    await readSettings({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: providerId,
        model: modelId,
        baseUrl,
        api: settings.api,
        apiKey: settings.apiKey,
      }),
    })
    return {
      previousModel,
      model: model.value?.model ?? modelName,
    }
  }

  const transport = new DefaultChatTransport<AssistantMessage>({
    api: '/api/chat',
    fetch: (_url, init) => assistantFetch('/api/chat', init),
  })

  const chat = useChat<AssistantMessage>(() => ({
    id: `assistant-${conversation.value}`,
    transport,
    onFinish(event) {
      const interrupted = event.isAbort || event.isDisconnect || event.isError || event.finishReason === 'interrupted'
      for (const tool of event.message.parts) {
        if (!isToolUIPart(tool) || tool.state !== 'input-available' || tool.providerExecuted || getToolName(tool) !== 'multiAwe') continue
        if (cards[tool.toolCallId]) continue
        if (interrupted) {
          cards[tool.toolCallId] = { busy: true, revision: 0 }
          void complete(tool.toolCallId, result('cancelled', '已停止本次工具请求。'), false)
        } else {
          void prepare(tool.toolCallId, tool.input)
        }
      }
    },
  }))

  const generating = computed(() => chat.status.value === 'submitted' || chat.status.value === 'streaming')
  const hasPendingAction = computed(() => Object.values(cards).some(card => card.busy || card.plan?.kind === 'form'))
  const busy = computed(() => generating.value || hasPendingAction.value)

  function resolvePending(plan: Result): Result | undefined {
    const data = plan.output.data as { instanceId?: string; expectedState?: 'running' | 'stopped'; priorPid?: number; state?: string } | undefined
    if (data?.instanceId && data.expectedState) {
      const runtime = manager.runtime(data.instanceId)
      const name = manager.profiles.find(profile => profile.id === data.instanceId)?.name ?? '目标实例'
      if (runtime?.error || runtime?.state === 'error') {
        return {
          ...plan, details: [plan.details, runtime.error].filter(Boolean).join('\n'),
          output: { status: 'error', message: `${name} · ${runtime.error?.includes('超时') ? '操作超时' : '操作失败'}`, data: { ...data, state: runtime.state } },
        }
      }
      if (runtime?.state === data.expectedState && (!data.priorPid || data.priorPid !== runtime.mainPid)) {
        return { ...plan, output: { status: 'ok', message: `${name} · ${stateLabels[data.expectedState]}`, data: { ...data, state: runtime.state } } }
      }
    } else if (data?.state && manager.snapshot?.ioSampling.state === 'ready') {
      return { ...plan, output: { status: 'ok', message: '磁盘和网络采样已就绪。', data: { state: 'ready' } } }
    } else if (data?.state && manager.snapshot?.ioSampling.state === 'error') {
      return {
        ...plan, details: [plan.details, manager.snapshot.ioSampling.message].filter(Boolean).join('\n'),
        output: { status: 'error', message: '磁盘和网络采样未能启动。', data: { state: 'error' } },
      }
    }
  }

  function waitForPending(plan: Result): Promise<Result> {
    const settled = resolvePending(plan)
    if (settled) return Promise.resolve(settled)
    return new Promise(resolve => {
      const stop = watch(() => manager.snapshot, () => {
        const next = resolvePending(plan)
        if (!next) return
        window.clearTimeout(timeout)
        stop()
        resolve(next)
      })
      const timeout = window.setTimeout(() => {
        stop()
        resolve(plan)
      }, 12_000)
    })
  }

  watch(() => manager.snapshot, () => {
    for (const [id, card] of Object.entries(cards)) {
      if (card.busy || card.plan?.kind !== 'result' || card.plan.output.status !== 'pending') continue
      const next = resolvePending(card.plan)
      if (next) cards[id] = { ...card, plan: next }
    }
  })

  async function complete(id: string, plan: AssistantPlan, continueChat = true) {
    const card = cards[id]
    if (!card) return
    if (plan.kind === 'form') {
      cards[id] = { ...card, busy: false, revision: card.revision + 1, plan, error: undefined }
      return
    }
    if (plan.output.status === 'pending') {
      cards[id] = { ...card, plan }
      plan = await waitForPending(plan)
    }
    const local = localIds.value.includes(id)
    cards[id] = { ...card, plan, error: undefined, busy: !local }
    if (local) return
    try {
      await chat.addToolOutput({ tool: 'multiAwe', toolCallId: id, output: plan.output })
    } catch (error) {
      unsentOutputs.set(id, plan.output)
      continuationError.value = new Error(messageFor(error))
      return
    } finally {
      cards[id] = { ...card, plan, error: undefined, busy: false }
    }
    const messages = chat.messages.value
    if (!continueChat || generating.value || unsentOutputs.size || !lastAssistantMessageIsCompleteWithToolCalls({ messages })) return
    const callIds = messages.at(-1)?.parts.filter(isToolUIPart).map(part => part.toolCallId).join(',')
    if (callIds && lastContinuation !== callIds) {
      lastContinuation = callIds
      try {
        await chat.sendMessage()
      } catch (error) {
        continuationError.value = new Error(messageFor(error))
      }
    }
  }

  async function prepare(id: string, input: unknown) {
    if (cards[id]) return
    cards[id] = { busy: true, revision: 0 }
    await complete(id, await prepareAssistantAction(input))
  }

  async function submit(id: string, values: Record<string, AssistantValue>) {
    const card = cards[id]
    if (!card || card.busy || card.plan?.kind !== 'form') return
    cards[id] = { ...card, busy: true, error: undefined }
    let plan: AssistantPlan
    try {
      plan = await submitAssistantAction(card.plan, values)
    } catch (error) {
      cards[id] = { ...card, busy: false, error: messageFor(error) }
      return
    }
    await complete(id, plan)
  }

  function cancel(id: string) {
    const card = cards[id]
    if (card && !card.busy && card.plan?.kind === 'form') void complete(id, result('cancelled', '已取消。'))
  }

  function localAction(action: AssistantAction) {
    if (hasPendingAction.value) return
    const id = `local-${localIds.value.length}`
    localIds.value.push(id)
    void prepare(id, { action })
  }

  async function send() {
    const text = draft.value.trim()
    if (!text || !model.value?.configured || busy.value || unsentOutputs.size) return
    continuationError.value = undefined
    draft.value = ''
    await chat.sendMessage({ text })
  }

  async function retry() {
    if (busy.value) return
    await connect(true)
    if (!model.value?.configured || !chat.messages.value.length) return
    continuationError.value = undefined
    try {
      for (const [toolCallId, output] of unsentOutputs) {
        await chat.addToolOutput({ tool: 'multiAwe', toolCallId, output })
        unsentOutputs.delete(toolCallId)
      }
      const tail = chat.messages.value.at(-1)
      if (tail?.role === 'assistant' && tail.parts.some(part => isToolUIPart(part) && part.state === 'output-available')) {
        await chat.sendMessage()
      } else {
        await chat.regenerate()
      }
    } catch (error) {
      continuationError.value = new Error(messageFor(error))
    }
  }

  function reset() {
    if (busy.value) return
    for (const id of Object.keys(cards)) delete cards[id]
    localIds.value = []
    draft.value = ''
    continuationError.value = undefined
    unsentOutputs.clear()
    lastContinuation = undefined
    conversation.value++
  }

  return {
    cards, localIds, draft, model, connectionError, connecting, generating, hasPendingAction, busy,
    messages: chat.messages, error: computed(() => continuationError.value ?? chat.error.value), stop: chat.stop,
    connect, configure, send, retry, reset, submit, cancel, localAction,
  }
})
