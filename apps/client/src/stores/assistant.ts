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
export type AssistantProfile = {
  id: string
  name: string
  provider: string
  modelId: string
  baseUrl?: string
  api?: 'chat' | 'responses' | 'anthropic-messages'
  reasoningEffort?: 'low' | 'medium' | 'high'
  temperature?: number
  maxOutputTokens?: number
  topP?: number
  topK?: number
  presencePenalty?: number
  frequencyPenalty?: number
  stopSequences?: string[]
  seed?: number
  timeoutMs?: number
  maxSteps?: number
  maxRetries?: number
  createdAt?: number
  updatedAt?: number
}
type AssistantConnection = Pick<AssistantProfile, 'provider' | 'baseUrl' | 'api'> & { id?: string }
export type AssistantCatalogModel = { id: string; label?: string }
export type AssistantModelSettings = {
  configured: boolean
  model: string
  provider?: string
  providerId?: string
  modelId?: string
  baseUrl?: string
  api?: 'chat' | 'responses' | 'anthropic-messages'
  profileId?: string
  profileName?: string
  reasoningEffort?: 'low' | 'medium' | 'high'
  temperature?: number
  maxOutputTokens?: number
  topP?: number
  topK?: number
  presencePenalty?: number
  frequencyPenalty?: number
  stopSequences?: string[]
  seed?: number
  timeoutMs?: number
  maxSteps?: number
  maxRetries?: number
}
type Result = Extract<AssistantPlan, { kind: 'result' }>
type Card = { busy: boolean; revision: number; plan?: AssistantPlan; error?: string }

class AssistantRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

function messageFor(error: unknown) {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message
  return '助手请求失败。'
}

function result(status: AssistantToolOutput['status'], message: string): Result {
  return { kind: 'result', output: { status, message } }
}

const sessionStorageKey = 'multi-awe.assistant.session.v1'
const activeProfileStorageKey = 'multi-awe.assistant.active-profile.v1'
const browserSecrets = new Map<string, string>()

function readSession(): { messages: AssistantMessage[]; draft: string } {
  if (typeof localStorage === 'undefined') return { messages: [], draft: '' }
  try {
    const parsed = JSON.parse(localStorage.getItem(sessionStorageKey) ?? 'null') as { messages?: AssistantMessage[]; draft?: string } | null
    const messages = Array.isArray(parsed?.messages) ? parsed.messages.slice(-500) : []
    return { messages, draft: typeof parsed?.draft === 'string' ? parsed.draft.slice(0, 20_000) : '' }
  } catch {
    return { messages: [], draft: '' }
  }
}

function writeSession(messages: AssistantMessage[], draft: string) {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(sessionStorageKey, JSON.stringify({ messages: messages.slice(-500), draft: draft.slice(0, 20_000) }))
  } catch {
    // Session recovery is best effort when browser storage is unavailable.
  }
}

function clearSession() {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(sessionStorageKey)
}

function restoreResultCards(messages: AssistantMessage[], cards: Record<string, Card>) {
  for (const message of messages) {
    for (const part of message.parts) {
      if (!isToolUIPart(part) || getToolName(part) !== 'multiAwe' || part.state !== 'output-available') continue
      const output = part.output
      if (!output || typeof output !== 'object' || !('status' in output) || !('message' in output)) continue
      if (!['ok', 'pending', 'error', 'cancelled'].includes(String(output.status)) || typeof output.message !== 'string') continue
      cards[part.toolCallId] = {
        busy: false,
        revision: 0,
        plan: { kind: 'result', output: output as AssistantToolOutput },
      }
    }
  }
}

export const useAssistantStore = defineStore('assistant', () => {
  const manager = useManagerStore()
  const endpoint = shallowRef<Endpoint>()
  const model = shallowRef<AssistantModelSettings>()
  const modelChange = shallowRef<{ previousModel: string; model: string }>()
  const profiles = ref<AssistantProfile[]>([])
  const activeProfileId = ref(localStorage.getItem(activeProfileStorageKey) ?? undefined)
  const savedProfile = computed(() =>
    profiles.value.find(profile => profile.id === activeProfileId.value) ??
    profiles.value.find(profile => profile.id === model.value?.profileId) ??
    [...profiles.value].sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0],
  )
  const profilesLoading = ref(false)
  const profilesError = ref('')
  const connectionError = ref('')
  const connecting = ref(false)
  const cards = shallowReactive<Record<string, Card>>(Object.create(null))
  const localIds = ref<string[]>([])
  const continuationError = shallowRef<Error>()
  const unsentOutputs = new Map<string, AssistantToolOutput>()
  const conversation = ref(0)
  const restoredSession = readSession()
  const draft = ref(restoredSession.draft)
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
      const message = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error : `助手服务请求失败（HTTP ${response.status}）。`
      throw new AssistantRequestError(message, response.status)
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
      api: body.api === 'chat' || body.api === 'responses' || body.api === 'anthropic-messages' ? body.api : undefined,
      profileId: typeof body.profileId === 'string' ? body.profileId : undefined,
      profileName: typeof body.profileName === 'string' ? body.profileName : undefined,
      reasoningEffort: body.reasoningEffort === 'low' || body.reasoningEffort === 'medium' || body.reasoningEffort === 'high'
        ? body.reasoningEffort : undefined,
      temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
      maxOutputTokens: typeof body.maxOutputTokens === 'number' ? body.maxOutputTokens : undefined,
      topP: typeof body.topP === 'number' ? body.topP : undefined,
      topK: typeof body.topK === 'number' ? body.topK : undefined,
      presencePenalty: typeof body.presencePenalty === 'number' ? body.presencePenalty : undefined,
      frequencyPenalty: typeof body.frequencyPenalty === 'number' ? body.frequencyPenalty : undefined,
      stopSequences: Array.isArray(body.stopSequences) ? body.stopSequences.filter((value): value is string => typeof value === 'string') : undefined,
      seed: typeof body.seed === 'number' ? body.seed : undefined,
      timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
      maxSteps: typeof body.maxSteps === 'number' ? body.maxSteps : undefined,
      maxRetries: typeof body.maxRetries === 'number' ? body.maxRetries : undefined,
    }
  }

  async function loadProfiles() {
    if (profilesLoading.value) return profiles.value
    profilesLoading.value = true
    profilesError.value = ''
    try {
      if (!desktop) {
        const stored = JSON.parse(localStorage.getItem('multi-awe.assistant.profiles.v1') ?? '[]')
        profiles.value = Array.isArray(stored) ? stored : []
      } else {
        const result = await invoke<Array<AssistantProfile & { model?: string }> | { profiles?: Array<AssistantProfile & { model?: string }> }>('assistant_profiles_list')
        const listed = Array.isArray(result) ? result : result.profiles ?? []
        profiles.value = listed.map(profile => ({ ...profile, modelId: profile.modelId || profile.model || '' }))
      }
    } catch (error) {
      profilesError.value = messageFor(error)
    } finally {
      profilesLoading.value = false
    }
    return profiles.value
  }

  async function saveProfile(profile: AssistantProfile, secret?: string) {
    let saved = profile
    if (desktop) {
      const stored = await invoke<AssistantProfile & { model?: string }>('assistant_profile_save', {
        input: { ...profile, model: profile.modelId, apiKey: secret },
      })
      saved = { ...stored, modelId: stored.modelId || stored.model || profile.modelId }
    } else {
      const next = profiles.value.filter(item => item.id !== profile.id)
      profiles.value = [...next, profile]
      localStorage.setItem('multi-awe.assistant.profiles.v1', JSON.stringify(profiles.value))
      if (secret) browserSecrets.set(profile.id, secret)
      else if (secret !== undefined) browserSecrets.delete(profile.id)
    }
    profiles.value = [...profiles.value.filter(item => item.id !== saved.id), saved]
    return saved
  }

  async function getProfileSecret(profileId: string) {
    if (!desktop) return browserSecrets.get(profileId)
    return invoke<string | null>('assistant_secret_get', { id: profileId })
  }

  async function activateProfile(profile: AssistantProfile) {
    const secret = await getProfileSecret(profile.id)
    await configureProfile(profile, secret ?? undefined)
  }

  async function credentialForDraft(config: AssistantConnection, secret?: string) {
    const existing = profiles.value.find(item => item.id === config.id)
    const sameEndpoint = existing?.provider === config.provider && existing.baseUrl === config.baseUrl
    return {
      requestKey: secret ?? (sameEndpoint ? (await getProfileSecret(existing.id)) ?? undefined : undefined),
      storedKey: secret ?? (existing && !sameEndpoint ? '' : undefined),
    }
  }

  async function listModels(config: AssistantConnection, secret: string | undefined, signal: AbortSignal) {
    const { requestKey } = await credentialForDraft(config, secret)
    signal.throwIfAborted()
    const response = await assistantFetch('/api/assistant/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: config.provider, baseUrl: config.baseUrl, api: config.api, apiKey: requestKey, profileId: config.id }),
      signal,
    }).catch((error: unknown) => {
      if (error instanceof AssistantRequestError && error.status === 404) {
        throw new Error('当前助手服务缺少模型列表接口。请退出 MultiAWE 并重新启动后再试。', { cause: error })
      }
      throw error
    })
    const body = await response.json() as { models?: AssistantCatalogModel[] }
    if (!Array.isArray(body.models)) throw new Error('助手服务未返回模型列表。')
    return body.models
  }

  async function testProfile(profile: AssistantProfile, secret?: string) {
    const { requestKey } = await credentialForDraft(profile, secret)
    await assistantFetch('/api/assistant/test', profileRequest(profile, requestKey))
  }

  async function saveAndActivateProfile(profile: AssistantProfile, secret?: string) {
    const { requestKey, storedKey } = await credentialForDraft(profile, secret)
    await configureProfile(profile, requestKey)
    let saved: AssistantProfile
    try {
      saved = await saveProfile(profile, storedKey)
    } catch (error) {
      throw new Error(`模型已启用，但未能保存供应商配置。${messageFor(error)}`, { cause: error })
    }
    localStorage.setItem(activeProfileStorageKey, saved.id)
    activeProfileId.value = saved.id
    return saved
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
        if (!model.value?.configured) {
          await loadProfiles()
          const activeProfile = profiles.value.find(profile => profile.id === activeProfileId.value)
          if (activeProfile) {
            try {
              await activateProfile(activeProfile)
            } catch {
              // The user can update saved profiles in AI provider settings.
            }
          }
        }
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

  function profileRequest(profile: AssistantProfile, apiKey?: string): RequestInit {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: profile.provider,
        model: profile.modelId,
        baseUrl: profile.baseUrl,
        api: profile.api,
        apiKey,
        profileId: profile.id,
        profileName: profile.name,
        reasoningEffort: profile.reasoningEffort,
        temperature: profile.temperature,
        maxOutputTokens: profile.maxOutputTokens,
        topP: profile.topP,
        topK: profile.topK,
        presencePenalty: profile.presencePenalty,
        frequencyPenalty: profile.frequencyPenalty,
        stopSequences: profile.stopSequences,
        seed: profile.seed,
        timeoutMs: profile.timeoutMs,
        maxSteps: profile.maxSteps,
        maxRetries: profile.maxRetries,
      }),
    }
  }

  async function configureProfile(profile: AssistantProfile, apiKey?: string) {
    const previousModel = model.value?.model
    await readSettings(profileRequest(profile, apiKey))
    if (!model.value?.configured) throw new Error('请填写模型供应商的 API 密钥。')
    const nextModel = model.value.model
    if (previousModel && nextModel && previousModel !== nextModel && (chat.messages.value.length || localIds.value.length)) {
      const conversationModel = modelChange.value?.previousModel ?? previousModel
      modelChange.value = nextModel === conversationModel ? undefined : { previousModel: conversationModel, model: nextModel }
    }
  }

  const transport = new DefaultChatTransport<AssistantMessage>({
    api: '/api/chat',
    fetch: (_url, init) => assistantFetch('/api/chat', init),
  })

  const chat = useChat<AssistantMessage>(() => ({
    id: `assistant-${conversation.value}`,
    messages: conversation.value === 0 ? restoredSession.messages : [],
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
  restoreResultCards(chat.messages.value, cards)

  watch([chat.messages, draft], ([messages, currentDraft]) => {
    writeSession(messages, currentDraft)
  }, { deep: true })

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
    modelChange.value = undefined
    for (const id of Object.keys(cards)) delete cards[id]
    localIds.value = []
    draft.value = ''
    continuationError.value = undefined
    unsentOutputs.clear()
    lastContinuation = undefined
    conversation.value++
    clearSession()
  }

  return {
    cards, localIds, draft, model, modelChange, savedProfile, profilesLoading, profilesError, connectionError, connecting, generating, hasPendingAction, busy,
    messages: chat.messages, error: computed(() => continuationError.value ?? chat.error.value), stop: chat.stop,
    connect, send, retry, reset, submit, cancel, localAction,
    loadProfiles, saveAndActivateProfile, testProfile, listModels,
  }
})
