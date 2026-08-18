import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { invoke } from '@tauri-apps/api/core'
import { isAgnesThinkingChat, supportsAssistantReasoning, type AssistantAction } from '@multi-awe/shared/assistant'
import { isAssistantQuestion, isLocalComputerInput, type AssistantQuestion } from '@multi-awe/shared/assistant-local'
import {
  GenerationError, newConversation, parseLocalOutput, readConversation, saveConversation, turnEvents, turnHistory,
  type Effort, type LocalDecision, type LocalRequest, type Message, type PendingTurn, type PermissionMode, type TurnEvent, type TurnInput,
} from '@/services/assistant-conversation'
import {
  clearAttachments, deleteAttachment, loadAttachmentPreview, uploadAttachment, maxAttachmentsPerMessage, maxAttachmentBytesPerMessage, type AssistantAttachment,
} from '@/services/assistant-attachments'
import { stateLabels } from '@multi-awe/shared'
import { desktop } from '@/services/native'
import {
  prepareAssistantAction, submitAssistantAction, type AssistantPlan, type AssistantToolOutput, type AssistantValue,
} from '@/services/assistant-actions'
import { useManagerStore } from '@/stores/manager'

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
type Card = { busy: boolean; revision: number; plan?: AssistantPlan; error?: string; local?: LocalRequest; question?: AssistantQuestion }

class AssistantRequestError extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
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

const activeProfileStorageKey = 'multi-awe.assistant.active-profile.v1'
const browserSecrets = new Map<string, string>()

function jsonPost(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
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
  const tavilyConfigured = ref(false)
  const tavilyKeySaved = ref(false)
  const tavilyError = ref('')
  const connecting = ref(false)
  const cards = shallowReactive<Record<string, Card>>(Object.create(null))
  const localIds = ref<string[]>([])
  const session = ref(readConversation())
  const draft = computed({ get: () => session.value.draft, set: value => { session.value.draft = value } })
  const messages = computed(() => session.value.messages)
  const error = shallowRef<Error>()
  const storageError = ref('')
  const uploadError = ref('')
  const uploading = ref(false)
  const generating = ref(false)
  const stopping = ref(false)
  const hasPendingAction = computed(() => Object.values(cards).some(card =>
    card.busy || card.plan?.kind === 'form' || ((card.local || card.question) && !card.plan),
  ))
  const busy = computed(() => generating.value || stopping.value || uploading.value || hasPendingAction.value)
  const canSend = computed(() => model.value?.configured && !busy.value && !session.value.pending && !modelChange.value &&
    !!(draft.value.trim() || session.value.attachments.length))
  const activeModelId = computed(() => session.value.modelId || model.value?.modelId || '')
  const reasoningMode = computed(() => {
    if (!model.value?.provider) return 'none'
    const settings = { provider: model.value.provider, modelId: activeModelId.value, api: model.value.api, baseUrl: model.value.baseUrl }
    if (isAgnesThinkingChat(settings)) return 'toggle'
    return supportsAssistantReasoning(settings) ? 'effort' : 'none'
  })
  const effortOptions = computed<{ id: Effort; label: string }[]>(() => reasoningMode.value === 'toggle'
    ? [{ id: 'default', label: '默认' }, { id: 'enabled', label: '开启思考' }]
    : [{ id: 'default', label: '默认' }, { id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }])
  const activeEffort = computed<Effort>(() => {
    const selected = session.value.effort ?? model.value?.reasoningEffort
    return reasoningMode.value === 'none' ? 'default' : effortOptions.value.find(option => option.id === selected)?.id ?? 'default'
  })
  let connection: Promise<void> | undefined
  let streaming: AbortController | undefined
  const runningLocal = shallowRef<{ stopped: boolean }>()
  const canStop = computed(() => generating.value || !!runningLocal.value)

  for (const message of messages.value) {
    for (const part of message.parts) {
      if (part.type !== 'tool') continue
      if (part.question && !part.output) {
        cards[part.toolCallId] = { busy: false, revision: 0, question: part.question }
        continue
      }
      if (part.local && !part.output) {
        cards[part.toolCallId] = { busy: false, revision: 0, local: part.local,
          error: part.local.decision ? '上次请求的结果尚未收到。可以核对同一次调用的执行结果。' : undefined }
        continue
      }
      // An interrupted desktop command may already have taken effect. Never dispatch it again on hydration.
      if (!part.output) {
        part.output = { status: 'cancelled', message: '上次会话中断，请核对本机状态后再发起操作。' }
        if (!session.value.pending) {
          session.value.pending = makeTurn({ type: 'tool-result', toolCallId: part.toolCallId, output: part.output })
        }
      }
      cards[part.toolCallId] = { busy: false, revision: 0, local: part.local, plan: { kind: 'result', output: part.output } }
    }
  }
  if (session.value.pending) error.value = new Error('上次回复尚未完成，可以重试。')
  function persist() {
    try {
      saveConversation(session.value)
      storageError.value = ''
    } catch { storageError.value = '本机聊天存储空间不足，本次对话暂时无法保存。' }
  }
  watch(session, persist, { deep: true })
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
      const code = body && typeof body === 'object' && 'code' in body && typeof body.code === 'string' ? body.code : undefined
      throw new AssistantRequestError(message, response.status, code)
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

  async function syncTavilyKey(secret?: string) {
    tavilyError.value = ''
    try {
      const key = await invoke<string | null>('assistant_tavily_key', { secret })
      tavilyKeySaved.value = !!key
      const response = await assistantFetch('/api/assistant/tavily', jsonPost({ apiKey: key ?? '' }))
      tavilyConfigured.value = (await response.json()).configured === true
    } catch (cause) {
      tavilyError.value = messageFor(cause)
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
        await syncTavilyKey()
        if (model.value?.configured) await reconcileProvider()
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
    if (busy.value) throw new Error('请等待当前操作完成后再更换供应商。')
    await readSettings(profileRequest(profile, apiKey))
    if (!model.value?.configured) throw new Error('请填写模型供应商的 API 密钥。')
    await reconcileProvider()
  }

  function connectionKey() {
    const settings = model.value
    return JSON.stringify([settings?.provider, settings?.baseUrl, settings?.api])
  }

  async function reconcileProvider() {
    const next = connectionKey()
    if (session.value.providerKey && session.value.providerKey !== next) {
      const previousModel = session.value.modelId
      const pending = session.value.pending
      if (pending) await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: session.value.sessionId }))
      session.value.modelId = undefined
      session.value.effort = undefined
      if (pending) {
        // A retry after a provider change rebuilds context on the selected endpoint.
        pending.modelId = activeModelId.value
        pending.reasoningEffort = activeEffort.value
        pending.retryGeneration = true
        pending.requestId = crypto.randomUUID()
      }
      if (messages.value.length && previousModel) {
        modelChange.value = { previousModel, model: model.value?.model ?? activeModelId.value }
      }
    }
    session.value.providerKey = next
  }

  function selectModel(id: string) {
    const next = id.trim()
    if (!next || next === activeModelId.value || busy.value || session.value.pending) return
    const previousModel = activeModelId.value
    session.value.modelId = next
    session.value.providerKey = connectionKey()
    if (reasoningMode.value === 'none' || (session.value.effort && session.value.effort !== activeEffort.value)) session.value.effort = 'default'
    if (messages.value.length) {
      modelChange.value = { previousModel, model: next }
    }
  }

  function selectEffort(effort: Effort) {
    if (!busy.value && !session.value.pending && reasoningMode.value !== 'none' && effortOptions.value.some(option => option.id === effort)) {
      session.value.effort = effort
    }
  }

  function selectPermission(mode: PermissionMode) {
    if (!busy.value && !session.value.pending) session.value.permission = mode
  }

  async function listConversationModels(signal: AbortSignal) {
    if (!model.value?.provider) return []
    return listModels({ provider: model.value.provider, baseUrl: model.value.baseUrl, api: model.value.api, id: model.value.profileId }, undefined, signal)
  }

  function resolvePending(plan: Result): Result | undefined {
    const data = plan.output.data as { instanceId?: string; expectedState?: 'running' | 'stopped'; priorPid?: number; state?: string } | undefined
    if (data?.instanceId && data.expectedState) {
      const runtime = manager.runtime(data.instanceId)
      const name = manager.profiles.find(profile => profile.id === data.instanceId)?.name ?? '目标实例'
      if (runtime?.error || runtime?.state === 'error') {
        return {
          ...plan, details: [plan.details, runtime.error].filter(Boolean).join('\n'),
          output: { ...plan.output, status: 'error', message: `${name} · ${runtime.error?.includes('超时') ? '操作超时' : '操作失败'}`, data: { ...data, state: runtime.state } },
        }
      }
      if (runtime?.state === data.expectedState && (!data.priorPid || data.priorPid !== runtime.mainPid)) {
        return { ...plan, output: { ...plan.output, status: 'ok', message: `${name} · ${stateLabels[data.expectedState]}`, data: { ...data, state: runtime.state } } }
      }
    } else if (data?.state && manager.snapshot?.ioSampling.state === 'ready') {
      return { ...plan, output: { ...plan.output, status: 'ok', message: '磁盘和网络采样已就绪。', data: { state: 'ready' } } }
    } else if (data?.state && manager.snapshot?.ioSampling.state === 'error') {
      return {
        ...plan, details: [plan.details, manager.snapshot.ioSampling.message].filter(Boolean).join('\n'),
        output: { ...plan.output, status: 'error', message: '磁盘和网络采样未能启动。', data: { state: 'error' } },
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
      if (card.busy || card.local || card.plan?.kind !== 'result' || card.plan.output.status !== 'pending') continue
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
    if (plan.output.status === 'pending' && !card.local) {
      cards[id] = { ...card, plan }
      plan = await waitForPending(plan)
    }
    cards[id] = { ...card, plan, error: undefined, busy: false }
    if (localIds.value.includes(id)) return
    for (const message of messages.value) {
      for (const part of message.parts) {
        if (part.type !== 'tool' || part.toolCallId !== id) continue
        if (part.approval && !plan.output.approval) plan.output.approval = part.approval
        part.output = plan.output
        if (card.local) part.local = card.local
      }
    }
    if (continueChat) {
      session.value.pending = makeTurn({ type: 'tool-result', toolCallId: id, output: plan.output })
      persist()
      await runTurn()
    }
  }

  async function decideLocal(id: string, decision: LocalDecision | 'status') {
    const card = cards[id]
    if (!card?.local || card.busy || card.plan || (decision === 'status') !== !!card.local.decision) return
    const sessionId = session.value.sessionId
    const execution = { stopped: false }
    runningLocal.value = execution
    if (decision !== 'status') card.local.decision = decision
    cards[id] = { ...card, busy: true, error: undefined }
    persist()
    let output: AssistantToolOutput
    try {
      await connect(decision === 'status')
      if (execution.stopped) {
        output = { status: 'cancelled', message: '本次本机操作请求已停止。' }
      } else {
        const response = await assistantFetch('/api/assistant/turn/local', jsonPost({ sessionId, toolCallId: id, decision }))
        output = parseLocalOutput(await response.json())
      }
    } catch (cause) {
      if (execution.stopped) {
        output = { status: 'error', message: '已请求停止，但未收到本机操作回执。请核对本机状态。' }
      } else if (cause instanceof AssistantRequestError && cause.code === 'TOOL_CONTEXT_LOST') {
        output = { status: 'error', message: '助手服务已失去这次调用的记录，无法核实执行结果。请先检查本机状态。' }
      } else if (cause instanceof AssistantRequestError &&
          (cause.code === 'LOCAL_DECISION_MISSING' || (cause.status === 403 && decision === 'approve'))) {
        card.local.decision = undefined
        cards[id] = { ...card, busy: false, error: '请核对本机操作并确认。' }
        persist()
        return
      } else {
        cards[id] = { ...card, busy: false, error: messageFor(cause) }
        return
      }
    } finally {
      runningLocal.value = undefined
    }
    if (execution.stopped && output.status === 'pending') output = { status: 'error', message: '已请求停止，尚未收到执行结果。请核对本机状态。' }
    await complete(id, { kind: 'result', output }, !execution.stopped)
  }

  async function prepare(id: string, input: unknown) {
    if (cards[id]) return
    if (isAssistantQuestion(input)) {
      cards[id] = { busy: false, revision: 0, question: input }
      return
    }
    if (isLocalComputerInput(input)) {
      const local = messages.value.flatMap(message => message.parts).find(part => part.type === 'tool' && part.toolCallId === id)
      if (local?.type !== 'tool' || !local.local) return
      cards[id] = { busy: false, revision: 0, local: local.local }
      return
    }
    cards[id] = { busy: true, revision: 0 }
    let plan: AssistantPlan
    try { plan = await prepareAssistantAction(input, !localIds.value.includes(id)) }
    catch (cause) { plan = result('error', messageFor(cause)) }
    await complete(id, plan)
  }

  async function submit(id: string, values: Record<string, AssistantValue>) {
    const card = cards[id]
    if (card?.question && !card.plan && !card.busy) {
      const answer = values.answer
      if ((typeof answer !== 'string' || !answer.trim()) && (!Array.isArray(answer) || !answer.length)) return
      cards[id] = { ...card, busy: true }
      return complete(id, { kind: 'result', output: { status: 'ok', message: card.question.question, data: answer } })
    }
    if (card?.local) return decideLocal(id, card.local.decision ? 'status' : 'confirm')
    if (!card || card.busy || card.plan?.kind !== 'form') return
    cards[id] = { ...card, busy: true, error: undefined }
    let plan: AssistantPlan
    try {
      plan = await submitAssistantAction(card.plan, values, !localIds.value.includes(id))
    } catch (cause) {
      cards[id] = { ...card, busy: false, error: messageFor(cause) }
      return
    }
    await complete(id, plan)
  }

  function cancel(id: string) {
    const card = cards[id]
    if (card?.local) { void decideLocal(id, 'decline'); return }
    if (card && !card.busy && !card.plan && card.question) { void complete(id, result('cancelled', '已跳过这个问题。')); return }
    if (card && !card.busy && card.plan?.kind === 'form') void complete(id, result('cancelled', '已取消。'))
  }

  function localAction(action: AssistantAction) {
    if (busy.value) return
    const id = 'local-' + crypto.randomUUID()
    localIds.value.push(id)
    void prepare(id, { action })
  }

  function makeTurn(input: TurnInput): PendingTurn {
    return {
      input, requestId: crypto.randomUUID(), responseId: crypto.randomUUID(),
      historyEnd: messages.value.at(-1)?.id, modelId: activeModelId.value || undefined, reasoningEffort: activeEffort.value,
      permission: session.value.permission,
    }
  }

  async function runTurn() {
    const turn = session.value.pending
    if (!turn || generating.value) return
    const controller = new AbortController()
    streaming = controller
    generating.value = true
    error.value = undefined
    let tool: Extract<TurnEvent, { type: 'tool' }> | undefined
    let restoreResult = false
    let answer = messages.value.find(message => message.id === turn.responseId)
    if (!answer) {
      messages.value.push({ id: turn.responseId, role: 'assistant', parts: [] })
      answer = messages.value.at(-1)!
    } else answer.parts = []
    const responseIndex = messages.value.findIndex(message => message.id === turn.responseId)
    const historyEnd = turn.retryGeneration ? messages.value[responseIndex - 1]?.id : turn.historyEnd
    try {
      const response = await assistantFetch('/api/assistant/turn', {
        ...jsonPost({ sessionId: session.value.sessionId, requestId: turn.requestId, modelId: turn.modelId,
          reasoningEffort: turn.reasoningEffort, permission: turn.permission ?? 'manual', history: turnHistory(messages.value, historyEnd),
          input: turn.retryGeneration ? { type: 'retry' } : turn.input }),
        signal: controller.signal,
      })
      for await (const event of turnEvents(response)) {
        if (event.type === 'text') {
          if (!event.text) continue
          const last = answer.parts.at(-1)
          if (last?.type === 'text') last.text += event.text
          else answer.parts.push(event)
        } else if (event.type === 'reasoning-summary') {
          if (!event.text) continue
          const summary = answer.parts.find(part => part.type === 'reasoning-summary' && part.id === event.id)
          if (summary?.type === 'reasoning-summary') summary.text += event.text
          else answer.parts.push(event)
        } else if (event.type === 'local-result') {
          if (event.input) {
            const local = { input: event.input }
            answer.parts.push({ type: 'tool', toolCallId: event.toolCallId, local, output: event.output })
            cards[event.toolCallId] = { busy: false, revision: 0, local, plan: { kind: 'result', output: event.output } }
          } else await complete(event.toolCallId, { kind: 'result', output: event.output }, false)
        } else if (event.type === 'tool') {
          if (tool) throw new Error('助手同时请求了多个本机操作。')
          tool = event
        }
      }
      controller.signal.throwIfAborted()
      if (tool) {
        const part: Extract<Message['parts'][number], { type: 'tool' }> = { type: 'tool', toolCallId: tool.toolCallId }
        if (isLocalComputerInput(tool.input)) {
          part.local = { input: tool.input }
          if (tool.reviewReason) part.local.reviewReason = tool.reviewReason
        } else if (isAssistantQuestion(tool.input)) part.question = tool.input
        if (tool.approval) part.approval = tool.approval
        answer.parts.push(part)
      }
      session.value.pending = undefined
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof GenerationError) {
        turn.retryGeneration = true
        turn.requestId = crypto.randomUUID()
      }
      if (turn.input.type === 'tool-result' && !turn.retryGeneration && cause instanceof AssistantRequestError && cause.code === 'TOOL_CONTEXT_LOST') {
        // A restarted sidecar can summarize the saved result without running the desktop operation again.
        for (const [id, card] of Object.entries(cards)) {
          if (card.local && card.plan?.kind === 'result' && card.plan.output.status === 'pending') {
            await complete(id, { kind: 'result', output: { status: 'error', message: '助手服务缺少执行回执。请核对本机状态。' } }, false)
          }
        }
        turn.retryGeneration = true
        turn.requestId = crypto.randomUUID()
        restoreResult = true
      } else {
        error.value = new Error(messageFor(cause))
        return
      }
    } finally {
      streaming = undefined
      generating.value = false
      persist()
    }
    if (restoreResult) await runTurn()
    else if (tool) {
      const existing = cards[tool.toolCallId]?.plan
      if (existing?.kind === 'result') await complete(tool.toolCallId, existing)
      else await prepare(tool.toolCallId, tool.input)
    }
  }

  async function send() {
    if (!canSend.value) return
    session.value.modelId = activeModelId.value
    session.value.effort = activeEffort.value
    session.value.providerKey = connectionKey()
    const text = draft.value.trim()
    const files = [...session.value.attachments]
    const turn = makeTurn({ type: 'message', text, attachmentIds: files.map(file => file.id) })
    const parts: Message['parts'] = files.map(file => ({ type: 'attachment', file }))
    if (text) parts.push({ type: 'text', text })
    messages.value.push({ id: crypto.randomUUID(), role: 'user', parts })
    session.value.pending = turn
    draft.value = ''
    session.value.attachments = []
    uploadError.value = ''
    await runTurn()
  }

  async function retry() {
    if (busy.value || connecting.value || modelChange.value || !session.value.pending) return
    await connect(true)
    if (model.value?.configured && !modelChange.value) await runTurn()
  }

  async function stop() {
    const current = streaming
    const local = runningLocal.value
    if ((!current && !local) || stopping.value) return
    stopping.value = true
    if (local) local.stopped = true
    const input = session.value.pending?.input
    const awaitingLocal = input?.type === 'tool-result' && cards[input.toolCallId]?.local
    if (!awaitingLocal) current?.abort()
    session.value.pending = undefined
    try {
      await assistantFetch('/api/assistant/turn/abort', jsonPost({ sessionId: session.value.sessionId }))
    } catch (cause) { current?.abort(); error.value = new Error('未能确认服务端已停止。' + messageFor(cause)) }
    finally { stopping.value = false }
  }

  async function editFailedMessage() {
    const pending = session.value.pending
    if (busy.value || pending?.input.type !== 'message') return
    const userIndex = pending.historyEnd ? messages.value.findIndex(message => message.id === pending.historyEnd) + 1 : 0
    const user = messages.value[userIndex]
    if (user?.role !== 'user') return
    // The failed request may still exist on the server. Restore the edited history on the next turn.
    stopping.value = true
    try { await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: session.value.sessionId })) }
    catch (cause) { error.value = new Error(messageFor(cause)); return }
    finally { stopping.value = false }
    draft.value = pending.input.text
    session.value.attachments = user.parts.flatMap(part => part.type === 'attachment' ? [part.file] : [])
    messages.value.splice(userIndex)
    session.value.pending = undefined
    error.value = undefined
  }

  async function attach(files: File[]) {
    if (busy.value || session.value.pending) return
    uploadError.value = ''
    if (files.length + session.value.attachments.length > maxAttachmentsPerMessage) {
      uploadError.value = '每条消息最多添加 4 个附件。'
      return
    }
    if (files.reduce((n, f) => n + f.size, 0) + session.value.attachments.reduce((n, f) => n + f.size, 0) > maxAttachmentBytesPerMessage) {
      uploadError.value = '每条消息的附件总大小最多为 16 MiB。'
      return
    }
    uploading.value = true
    try {
      for (const file of files) session.value.attachments.push(await uploadAttachment(assistantFetch, session.value.sessionId, file))
    } catch (cause) { uploadError.value = messageFor(cause) }
    finally { uploading.value = false }
  }

  async function removeAttachment(id: string) {
    if (busy.value || session.value.pending) return
    uploading.value = true
    try {
      await deleteAttachment(assistantFetch, session.value.sessionId, id)
      session.value.attachments = session.value.attachments.filter(file => file.id !== id)
      uploadError.value = ''
    } catch (cause) { uploadError.value = messageFor(cause) }
    finally { uploading.value = false }
  }

  function preview(file: AssistantAttachment) {
    return loadAttachmentPreview(assistantFetch, session.value.sessionId, file.id)
  }

  async function reset(keepSelectedModel = false) {
    if (busy.value) return
    const nextModelId = keepSelectedModel ? session.value.modelId : undefined
    // Delete the old session's file bytes before dropping its local references.
    uploading.value = true
    try {
      await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: session.value.sessionId }))
      await clearAttachments(assistantFetch, session.value.sessionId)
      session.value = { ...newConversation(), modelId: nextModelId, providerKey: connectionKey() }
      modelChange.value = undefined
      for (const id of Object.keys(cards)) delete cards[id]
      localIds.value = []
      error.value = undefined
      uploadError.value = ''
    } catch (cause) { uploadError.value = messageFor(cause) }
    finally { uploading.value = false }
  }

  return {
    cards, localIds, draft, model, modelChange, savedProfile, profilesLoading, profilesError, connectionError, connecting,
    generating, canStop, hasPendingAction, busy, messages, error, storageError, uploadError, uploading, canSend, activeModelId, activeEffort, reasoningMode, effortOptions,
    pending: computed(() => session.value.pending), attachments: computed(() => session.value.attachments), permission: computed(() => session.value.permission),
    connect, send, retry, stop, reset, submit, cancel, localAction, attach, removeAttachment, preview, editFailedMessage,
    tavilyConfigured, tavilyKeySaved, tavilyError, syncTavilyKey,
    selectModel, selectEffort, selectPermission, listConversationModels, loadProfiles, saveAndActivateProfile, testProfile, listModels,
  }
})
