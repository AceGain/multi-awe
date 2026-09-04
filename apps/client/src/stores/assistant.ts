import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { invoke } from '@tauri-apps/api/core'
import { desktopApprovalResponseSchema, isAgnesThinkingChat, supportsAssistantReasoning, type AssistantAction } from '@multi-awe/shared/assistant'
import { isAssistantQuestion, isLocalComputerInput, type AssistantQuestion } from '@multi-awe/shared/assistant-local'
import {
  deserializeConversation, GenerationError, newConversation, parseLocalOutput, readConversation, readStoredConversation,
  saveConversation, serializeConversation, turnEvents, turnHistory,
  type Conversation, type Effort, type LocalDecision, type LocalRequest, type Message, type PendingTurn, type PermissionMode, type TurnEvent, type TurnInput,
} from '@/services/assistant-conversation'
import {
  clearAttachments, deleteAttachment, loadAttachmentPreview, uploadAttachment, maxAttachmentsPerMessage, maxAttachmentBytesPerMessage, type AssistantAttachment,
} from '@/services/assistant-attachments'
import { stateLabels } from '@multi-awe/shared'
import { desktop } from '@/services/native'
import {
  prepareAssistantAction, submitAssistantAction, type AssistantPlan, type AssistantToolOutput, type AssistantValue, type DesktopAuthorizer,
} from '@/services/assistant-actions'
import * as v from 'valibot'
import { useManagerStore } from '@/stores/manager'

type Endpoint = { url: string; token: string }
type StoredConversation = { snapshot: string | null; revision: number }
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
type Card = { busy: boolean; revision: number; plan?: AssistantPlan; error?: string; local?: LocalRequest; question?: AssistantQuestion; requiresApproval?: boolean }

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

function legacyActiveProfileId() {
  try { return localStorage.getItem(activeProfileStorageKey) ?? undefined } catch { return undefined }
}

function jsonPost(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export const useAssistantStore = defineStore('assistant', () => {
  const manager = useManagerStore()
  const endpoint = shallowRef<Endpoint>()
  const model = shallowRef<AssistantModelSettings>()
  const modelChange = shallowRef<{ previousModel: string; model: string }>()
  const profiles = ref<AssistantProfile[]>([])
  const activeProfileId = ref(desktop ? undefined : legacyActiveProfileId())
  const savedProfile = computed(() =>
    profiles.value.find(profile => profile.id === activeProfileId.value) ??
    profiles.value.find(profile => profile.id === model.value?.profileId) ??
    [...profiles.value].sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0],
  )
  const profilesLoading = ref(false)
  const profilesError = ref('')
  const connectionError = ref('')
  const providerRestoreError = ref('')
  const tavilyConfigured = ref(false)
  const tavilyKeySaved = ref(false)
  const tavilyError = ref('')
  const connecting = ref(false)
  const cards = shallowReactive<Record<string, Card>>(Object.create(null))
  const localIds = ref<string[]>([])
  const session = ref(desktop ? newConversation() : readConversation())
  const sessionReady = ref(!desktop)
  const sessionLoadError = ref('')
  const draft = computed({ get: () => session.value.draft, set: value => { session.value.draft = value } })
  const messages = computed(() => session.value.messages)
  const error = shallowRef<Error>()
  const storageError = ref('')
  const uploadError = ref('')
  const uploading = ref(false)
  const generating = ref(false)
  const waitingForRuntime = ref(false)
  const stopping = ref(false)
  const hasPendingAction = computed(() => Object.values(cards).some(card =>
    card.busy || card.plan?.kind === 'form' || ((card.local || card.question) && !card.plan),
  ))
  const busy = computed(() => generating.value || stopping.value || uploading.value || hasPendingAction.value)
  const selectedSettings = computed(() => {
    const saved = savedProfile.value
    if (model.value?.configured && (!connecting.value || !saved || model.value.profileId === saved.id)) return model.value
    return saved
  })
  const canSend = computed(() => sessionReady.value && !profilesLoading.value && !!selectedSettings.value && !providerRestoreError.value &&
    (!session.value.providerKey || session.value.providerKey === connectionKey()) &&
    !busy.value && !session.value.pending && !modelChange.value && !!(draft.value.trim() || session.value.attachments.length))
  const activeModelId = computed(() => session.value.modelId || selectedSettings.value?.modelId || '')
  const reasoningMode = computed(() => {
    const selected = selectedSettings.value
    if (!selected?.provider) return 'none'
    const settings = { provider: selected.provider, modelId: activeModelId.value, api: selected.api, baseUrl: selected.baseUrl }
    if (isAgnesThinkingChat(settings)) return 'toggle'
    return supportsAssistantReasoning(settings) ? 'effort' : 'none'
  })
  const effortOptions = computed<{ id: Effort; label: string }[]>(() => reasoningMode.value === 'toggle'
    ? [{ id: 'default', label: '默认' }, { id: 'enabled', label: '开启思考' }]
    : [{ id: 'default', label: '默认' }, { id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }])
  const activeEffort = computed<Effort>(() => {
    const selected = session.value.effort ?? selectedSettings.value?.reasoningEffort
    return reasoningMode.value === 'none' ? 'default' : effortOptions.value.find(option => option.id === selected)?.id ?? 'default'
  })
  let connection: Promise<void> | undefined
  let profileLoad: Promise<AssistantProfile[]> | undefined
  let conversationLoad: Promise<void> | undefined
  let conversationRevision = 0
  let lastSnapshot: string | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let conversationWrites = Promise.resolve(true)
  let streaming: { controller: AbortController; dispatched: boolean; firstDispatch: boolean } | undefined
  const runningLocal = shallowRef<{ stopped: boolean; dispatched: boolean }>()
  const canStop = computed(() => generating.value || !!runningLocal.value)

  function restoreCards() {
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
          part.output = { status: 'cancelled', message: '上次会话中断，请核对本机状态后再发起操作。', approval: part.approval }
          if (!session.value.pending) {
            session.value.pending = makeTurn({ type: 'tool-result', toolCallId: part.toolCallId, output: part.output })
          }
        }
        cards[part.toolCallId] = { busy: false, revision: 0, local: part.local, plan: { kind: 'result', output: part.output } }
      }
    }
    if (session.value.pending) error.value = new Error('上次回复尚未完成，可以重试。')
  }
  if (!desktop) restoreCards()

  function loadConversation() {
    if (sessionReady.value) return Promise.resolve()
    if (conversationLoad) return conversationLoad
    sessionLoadError.value = ''
    conversationLoad = (async () => {
      const legacy = readStoredConversation()
      const hasLegacyContent = legacy && (legacy.draft || legacy.messages.length || legacy.attachments.length ||
        legacy.pending || legacy.modelId || legacy.effort || legacy.permission !== 'manual')
      const stored = await invoke<StoredConversation>('assistant_conversation_load', {
        legacySnapshot: hasLegacyContent ? serializeConversation(legacy) : undefined,
      })
      const restored = stored.snapshot === null ? newConversation() : deserializeConversation(stored.snapshot)
      conversationRevision = stored.revision
      lastSnapshot = serializeConversation(restored)
      session.value = restored
      restoreCards()
      sessionReady.value = true
    })().catch(cause => { sessionLoadError.value = messageFor(cause) })
      .finally(() => { conversationLoad = undefined })
    return conversationLoad
  }

  function persist(replacement?: Conversation) {
    clearTimeout(saveTimer)
    saveTimer = undefined
    conversationWrites = conversationWrites.then(async () => {
      if (!sessionReady.value) return false
      try {
        const current = replacement ?? session.value
        if (desktop) {
          const snapshot = serializeConversation(current)
          if (snapshot !== lastSnapshot) {
            conversationRevision = await invoke<number>('assistant_conversation_save', { revision: conversationRevision, snapshot })
            lastSnapshot = snapshot
          }
        } else saveConversation(current)
        storageError.value = ''
        return true
      } catch (cause) {
        storageError.value = messageFor(cause)
        return false
      }
    })
    return conversationWrites
  }

  watch(session, () => {
    if (!sessionReady.value) return
    if (!generating.value) void persist()
    else if (saveTimer === undefined) saveTimer = setTimeout(() => { void persist() }, 250)
  }, { deep: true })
  onScopeDispose(() => clearTimeout(saveTimer))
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

  function loadProfiles() {
    if (profileLoad) return profileLoad
    profilesLoading.value = true
    profilesError.value = ''
    profileLoad = (async () => {
      if (!desktop) {
        const stored = JSON.parse(localStorage.getItem('multi-awe.assistant.profiles.v1') ?? '[]')
        profiles.value = Array.isArray(stored) ? stored : []
      } else {
        const result = await invoke<{ profiles: Array<AssistantProfile & { model?: string }>; activeProfileId: string | null }>(
          'assistant_profiles_list', { legacyActiveProfileId: legacyActiveProfileId() },
        )
        profiles.value = result.profiles.map(profile => ({ ...profile, modelId: profile.modelId || profile.model || '' }))
        activeProfileId.value = result.activeProfileId ?? undefined
      }
    })().catch(cause => { profilesError.value = messageFor(cause) }).then(() => profiles.value).finally(() => {
      profilesLoading.value = false
      profileLoad = undefined
    })
    return profileLoad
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
    if (busy.value || connecting.value) throw new Error('请等待当前操作完成后再更换供应商。')
    await configureProfile(profile, requestKey)
    let saved: AssistantProfile
    try {
      saved = await saveProfile(profile, storedKey)
    } catch (error) {
      throw new Error(`模型已启用，但未能保存供应商配置。${messageFor(error)}`, { cause: error })
    }
    if (!desktop) localStorage.setItem(activeProfileStorageKey, saved.id)
    activeProfileId.value = saved.id
    providerRestoreError.value = ''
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
    if (!desktop) return
    if (connection) return connection
    if (!force && endpoint.value && model.value) return
    connecting.value = true
    connectionError.value = ''
    providerRestoreError.value = ''
    const conversationReady = loadConversation()
    const profilesReady = loadProfiles()
    connection = (async () => {
      try {
        const address = await invoke<Endpoint>('assistant_endpoint')
        const localUrl = new URL(address.url)
        if (localUrl.hostname !== '127.0.0.1' || localUrl.protocol !== 'http:' || !address.token ||
          localUrl.username || localUrl.password) throw new Error('助手服务地址无效。')
        endpoint.value = { url: localUrl.origin, token: address.token }
        await readSettings()
        await syncTavilyKey()
        await Promise.all([conversationReady, profilesReady])
        providerRestoreError.value = profilesError.value
        const profile = savedProfile.value
        if (!providerRestoreError.value && profile && (!model.value?.configured || model.value.profileId !== profile.id)) {
          try {
            await activateProfile(profile)
          } catch (cause) {
            providerRestoreError.value = messageFor(cause)
          }
        } else if (model.value?.configured) {
          await reconcileProvider()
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
    await readSettings(profileRequest(profile, apiKey))
    if (!model.value?.configured) throw new Error('请填写模型供应商的 API 密钥。')
    await reconcileProvider()
  }

  function connectionKey(settings = selectedSettings.value) {
    return JSON.stringify([settings?.provider, settings?.baseUrl, settings?.api])
  }

  async function reconcileProvider() {
    if (!sessionReady.value) return
    const next = connectionKey(model.value)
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
    if (session.value.providerKey || session.value.modelId || messages.value.length) session.value.providerKey = next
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
    const data = plan.output.data as { instanceId?: string; expectedState?: 'running' | 'stopped'; priorPid?: number } | undefined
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
      await runTurn()
    } else await persist()
  }

  async function decideLocal(id: string, decision: LocalDecision | 'status') {
    const card = cards[id]
    if (!card?.local || card.busy || card.plan || (decision === 'status') !== !!card.local.decision) return
    const sessionId = session.value.sessionId
    const execution = { stopped: false, dispatched: false }
    runningLocal.value = execution
    if (decision !== 'status') card.local.decision = decision
    cards[id] = { ...card, busy: true, error: undefined }
    let output: AssistantToolOutput
    try {
      if (!await persist()) throw new Error(storageError.value)
      if (!execution.stopped) await connect(decision === 'status')
      if (execution.stopped) {
        output = { status: 'cancelled', message: '本次本机操作请求已停止。' }
      } else {
        execution.dispatched = true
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
        await persist()
        return
      } else {
        if (!execution.dispatched && decision !== 'status') card.local.decision = undefined
        cards[id] = { ...card, busy: false, error: messageFor(cause) }
        await persist()
        return
      }
    } finally {
      runningLocal.value = undefined
    }
    if (execution.stopped) {
      finishStoppedReply()
      if (output.status === 'pending') output = { status: 'error', message: '已请求停止，尚未收到执行结果。请核对本机状态。' }
    }
    await complete(id, { kind: 'result', output }, !execution.stopped)
  }

  async function runDesktopAction(id: string, run: (authorize?: DesktopAuthorizer) => Promise<AssistantPlan>) {
    if (!cards[id]?.requiresApproval) return { plan: await run(), continueChat: true }
    const execution = { stopped: false, dispatched: true }
    const sessionId = session.value.sessionId
    runningLocal.value = execution
    const authorize: DesktopAuthorizer = async (operation, confirmed) => {
      if (execution.stopped) throw new Error('本次桌面操作已停止。')
      const response = await assistantFetch('/api/assistant/turn/desktop', jsonPost({ sessionId, toolCallId: id, operation, confirmed }))
      const receipt = v.safeParse(desktopApprovalResponseSchema, await response.json())
      if (!receipt.success) throw new Error('助手服务未返回有效的桌面审批结果。')
      if (receipt.output.decision !== 'confirm') {
        const part = messages.value.at(-1)?.parts.find(part => part.type === 'tool' && part.toolCallId === id)
        if (part?.type === 'tool') part.approval = receipt.output.approval
        if (!await persist()) throw new Error(storageError.value || '未能保存桌面审批记录。')
      }
      if (execution.stopped) throw new Error('本次桌面操作已停止。')
      return receipt.output
    }
    try {
      const plan = await run(authorize)
      return { plan, continueChat: !execution.stopped }
    } catch (cause) {
      if (!execution.stopped) throw cause
      return { plan: result('cancelled', '本次桌面操作已停止。'), continueChat: false }
    } finally {
      if (execution.stopped) finishStoppedReply()
      runningLocal.value = undefined
    }
  }

  async function prepare(id: string, input: unknown, requiresApproval?: boolean) {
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
    cards[id] = { busy: true, revision: 0, requiresApproval }
    let outcome: Awaited<ReturnType<typeof runDesktopAction>>
    try { outcome = await runDesktopAction(id, authorize => prepareAssistantAction(input, !localIds.value.includes(id), authorize)) }
    catch (cause) { outcome = { plan: result('error', messageFor(cause)), continueChat: true } }
    await complete(id, outcome.plan, outcome.continueChat)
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
    const form = card.plan
    let outcome: Awaited<ReturnType<typeof runDesktopAction>>
    try {
      outcome = await runDesktopAction(id, authorize => submitAssistantAction(form, values, !localIds.value.includes(id), authorize))
    } catch (cause) {
      cards[id] = { ...card, busy: false, error: messageFor(cause) }
      return
    }
    await complete(id, outcome.plan, outcome.continueChat)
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
      permission: session.value.permission, dispatched: false,
    }
  }

  async function runTurn(reconnect = false) {
    const turn = session.value.pending
    if (!turn || generating.value) return
    const controller = new AbortController()
    const request = { controller, dispatched: false, firstDispatch: turn.dispatched === false }
    streaming = request
    generating.value = true
    waitingForRuntime.value = connecting.value || !model.value?.configured
    error.value = undefined
    const expectedProvider = session.value.providerKey
    let tool: Extract<TurnEvent, { type: 'tool' }> | undefined
    let restoreResult = false
    try {
      if (!await persist()) throw new Error(storageError.value)
      controller.signal.throwIfAborted()
      await connect(reconnect)
      controller.signal.throwIfAborted()
      if (!model.value?.configured || providerRestoreError.value) {
        throw new Error(providerRestoreError.value || connectionError.value || '请先配置 AI 供应商。')
      }
      if (modelChange.value || (expectedProvider && expectedProvider !== connectionKey())) {
        throw new Error('当前供应商已改变，请确认配置后重试。')
      }
      if (turn.dispatched === false) {
        // A reload after this write must treat the turn as possibly sent.
        turn.dispatched = true
        if (!await persist()) {
          turn.dispatched = false
          throw new Error(storageError.value)
        }
      }
      controller.signal.throwIfAborted()
      waitingForRuntime.value = false
      let answer = messages.value.find(message => message.id === turn.responseId)
      if (!answer) {
        const previous = messages.value.at(-1)
        // Each tool continuation carries the visible reply's start through bounded history saves.
        const createdAt = previous?.role === 'assistant' ? previous.createdAt : Date.now()
        messages.value.push({ id: turn.responseId, role: 'assistant', createdAt, endedAt: null, parts: [] })
        answer = messages.value.at(-1)!
      } else {
        answer.parts = []
        answer.endedAt = null
      }
      const responseIndex = messages.value.findIndex(message => message.id === turn.responseId)
      const historyEnd = turn.retryGeneration ? messages.value[responseIndex - 1]?.id : turn.historyEnd
      request.dispatched = true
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
      // A stopped tool-result stream can still deliver its final receipt.
      if (session.value.pending !== turn) {
        finishStoppedReply()
        return
      }
      if (tool) {
        const part: Extract<Message['parts'][number], { type: 'tool' }> = { type: 'tool', toolCallId: tool.toolCallId }
        if (isLocalComputerInput(tool.input)) {
          part.local = { input: tool.input }
          if (tool.reviewReason) part.local.reviewReason = tool.reviewReason
        } else if (isAssistantQuestion(tool.input)) part.question = tool.input
        if (tool.approval) part.approval = tool.approval
        answer.parts.push(part)
      } else answer.endedAt = Date.now()
      session.value.pending = undefined
    } catch (cause) {
      if (controller.signal.aborted || session.value.pending !== turn) {
        if (streaming === request) finishStoppedReply()
        return
      }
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
      if (streaming === request) {
        await persist()
        streaming = undefined
        generating.value = false
        waitingForRuntime.value = false
      }
    }
    if (restoreResult) await runTurn()
    else if (tool) {
      const existing = cards[tool.toolCallId]?.plan
      if (existing?.kind === 'result') await complete(tool.toolCallId, existing)
      else await prepare(tool.toolCallId, tool.input, tool.requiresApproval)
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
    messages.value.push({ id: crypto.randomUUID(), role: 'user', createdAt: Date.now(), parts })
    session.value.pending = turn
    draft.value = ''
    session.value.attachments = []
    uploadError.value = ''
    await runTurn()
  }

  async function retry() {
    if (busy.value || modelChange.value || !session.value.pending) return
    await runTurn(true)
  }

  function finishStoppedReply() {
    const reply = messages.value.at(-1)
    if (reply?.role === 'assistant') reply.endedAt ??= Date.now()
  }

  async function stop() {
    const current = streaming
    const local = runningLocal.value
    if ((!current && !local) || stopping.value) return
    stopping.value = true
    if (local) local.stopped = true
    const turn = session.value.pending
    const input = turn?.input
    const awaitingLocal = input?.type === 'tool-result' && cards[input.toolCallId]?.local
    if (current && (!awaitingLocal || !current.dispatched)) {
      finishStoppedReply()
      current.controller.abort()
    }
    if (current && !current.dispatched) {
      streaming = undefined
      generating.value = false
      waitingForRuntime.value = false
      if (current.firstDispatch && turn) restorePendingDraft(turn)
    }
    session.value.pending = undefined
    try {
      if (current?.dispatched || local?.dispatched) {
        await assistantFetch('/api/assistant/turn/abort', jsonPost({ sessionId: session.value.sessionId }))
      }
    } catch (cause) { current?.controller.abort(); error.value = new Error('未能确认服务端已停止。' + messageFor(cause)) }
    finally {
      await persist()
      stopping.value = false
    }
  }

  async function editFailedMessage() {
    const pending = session.value.pending
    if (busy.value || pending?.input.type !== 'message') return
    // The failed request may still exist on the server. Restore the edited history on the next turn.
    stopping.value = true
    try {
      if (pending.dispatched !== false) {
        await connect()
        await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: session.value.sessionId }))
      }
    }
    catch (cause) { error.value = new Error(messageFor(cause)); return }
    finally { stopping.value = false }
    if (!restorePendingDraft(pending)) return
    session.value.pending = undefined
    error.value = undefined
    await persist()
  }

  function restorePendingDraft(turn: PendingTurn) {
    if (turn.input.type !== 'message') return false
    const historyIndex = messages.value.findIndex(message => message.id === turn.historyEnd)
    if (turn.historyEnd && historyIndex < 0) return false
    const userIndex = historyIndex + 1
    const user = messages.value[userIndex]
    if (user?.role !== 'user') return false
    draft.value = [turn.input.text, draft.value].filter(Boolean).join('\n\n')
    session.value.attachments = user.parts.flatMap(part => part.type === 'attachment' ? [part.file] : [])
    messages.value.splice(userIndex)
    return true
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

  async function preview(file: AssistantAttachment) {
    const sessionId = session.value.sessionId
    await connect()
    return loadAttachmentPreview(assistantFetch, sessionId, file.id)
  }

  async function reset(keepSelectedModel = false) {
    if (busy.value || !sessionReady.value) return
    const previous = session.value
    const nextModelId = keepSelectedModel ? session.value.modelId : undefined
    const next = { ...newConversation(), modelId: nextModelId, providerKey: nextModelId ? connectionKey() : undefined }
    uploading.value = true
    try {
      if (!await persist(next)) return
      session.value = next
      modelChange.value = undefined
      for (const id of Object.keys(cards)) delete cards[id]
      localIds.value = []
      error.value = undefined
      uploadError.value = ''
      if (endpoint.value || previous.attachments.length ||
          previous.messages.some(message => message.parts.some(part => part.type === 'attachment'))) {
        await connect()
        await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: previous.sessionId }))
        await clearAttachments(assistantFetch, previous.sessionId)
      }
    } catch (cause) { uploadError.value = '新对话已建立，清理上一轮会话失败。' + messageFor(cause) }
    finally { uploading.value = false }
  }

  return {
    cards, localIds, draft, model, modelChange, savedProfile, profilesLoading, profilesError, connectionError, providerRestoreError, connecting,
    generating, waitingForRuntime, canStop, hasPendingAction, busy, messages, error, storageError, sessionLoadError, sessionReady,
    uploadError, uploading, canSend, activeModelId, activeEffort, reasoningMode, effortOptions,
    pending: computed(() => session.value.pending), attachments: computed(() => session.value.attachments), permission: computed(() => session.value.permission),
    connect, loadConversation, send, retry, stop, reset, submit, cancel, localAction, attach, removeAttachment, preview, editFailedMessage,
    tavilyConfigured, tavilyKeySaved, tavilyError, syncTavilyKey,
    selectModel, selectEffort, selectPermission, listConversationModels, loadProfiles, saveAndActivateProfile, testProfile, listModels,
  }
})
