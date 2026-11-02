import { streamAssistantTurn } from '@/services/assistant-chat'
import { proxy, subscribe } from 'valtio/vanilla'
import { subscribeKey } from 'valtio/vanilla/utils'
import { bindStore } from './store'
import { invoke } from '@tauri-apps/api/core'
import { desktopApprovalResponseSchema, isAgnesThinkingChat, supportsAssistantReasoning, type AssistantAction } from '@multi-awe/shared/assistant'
import { isAssistantQuestion, isLocalComputerInput, type AssistantQuestion } from '@multi-awe/shared/assistant-local'
import {
  deserializeConversation, GenerationError, newConversation, parseLocalOutput, readConversation, readStoredConversation,
  saveConversation, serializeConversation, turnHistory,
  type Conversation, type Effort, type LocalDecision, type LocalRequest, type Message, type PendingTurn, type PermissionMode, type TurnEvent, type TurnInput,
} from '@/services/assistant-conversation'
import {
  clearAttachments, deleteAttachment, loadAttachmentPreview, uploadAttachment, maxAttachmentsPerMessage, maxAttachmentBytesPerMessage, type AssistantAttachment,
} from '@/services/assistant-attachments'
import { desktop } from '@/services/native'
import {
  prepareAssistantAction, submitAssistantAction, type AssistantPlan, type AssistantToolOutput, type AssistantValue, type DesktopAuthorizer,
} from '@/services/assistant-actions'
import * as v from 'valibot'
import { getManagerStore } from '@/stores/manager'
import { translate as t, type MessageKey } from '@/i18n'

type Endpoint = { url: string; token: string }
type StoredConversation = { snapshot: string | null; revision: number }
type TavilySettings = { key: string | null; configured: boolean }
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
  return t('assistant.requestFailed')
}

function result(status: AssistantToolOutput['status'], message: string): Result {
  return { kind: 'result', output: { status, message } }
}

type EffortOption = { id: Effort; label: MessageKey }
const toggleOptions: EffortOption[] = [{ id: 'default', label: 'model.defaultEffort' }, { id: 'enabled', label: 'assistant.enableThinking' }]
const reasoningOptions: EffortOption[] = [
  { id: 'default', label: 'model.defaultEffort' }, { id: 'low', label: 'model.low' },
  { id: 'medium', label: 'model.medium' }, { id: 'high', label: 'model.high' },
]
const activeProfileStorageKey = 'multi-awe.assistant.active-profile.v1'
const browserSecrets = new Map<string, string>()

function legacyActiveProfileId() {
  try { return localStorage.getItem(activeProfileStorageKey) ?? undefined } catch { return undefined }
}

function jsonPost(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

export function createAssistantStore() {
  const manager = getManagerStore()
  const conversation = proxy({ current: desktop ? newConversation() : readConversation() })
  const state = proxy({
    conversation,
    model: undefined as AssistantModelSettings | undefined,
    modelChange: undefined as { previousModel: string; model: string } | undefined,
    profiles: [] as AssistantProfile[],
    activeProfileId: desktop ? undefined : legacyActiveProfileId(),
    initialModel: '',
    profilesLoading: false,
    profilesSaving: false,
    profileSyncing: false,
    profilesError: '',
    connectionError: '',
    providerRestoreError: '',
    tavilyConfigured: false,
    tavilyKeySaved: false,
    tavilyError: '',
    connecting: false,
    cards: Object.create(null) as Record<string, Card>,
    localIds: [] as string[],
    sessionReady: !desktop,
    sessionLoadError: '',
    error: undefined as Error | undefined,
    storageError: '',
    uploadError: '',
    uploading: false,
    generating: false,
    waitingForRuntime: false,
    stopping: false,
    runningLocal: undefined as { stopped: boolean; dispatched: boolean } | undefined,
    get savedProfile(): AssistantProfile | undefined {
      return this.profiles.find(profile => profile.id === this.activeProfileId) ??
        this.profiles.find(profile => profile.id === this.model?.profileId) ??
        [...this.profiles].sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0]
    },
    get draft() { return conversation.current.draft },
    set draft(value: string) { conversation.current.draft = value },
    get messages() { return conversation.current.messages },
    get pending() { return conversation.current.pending },
    get attachments() { return conversation.current.attachments },
    get permission() { return conversation.current.permission },
    get hasPendingAction(): boolean {
      return Object.values(this.cards).some(card =>
        card.busy || card.plan?.kind === 'form' || ((card.local || card.question) && !card.plan))
    },
    get busy(): boolean { return this.generating || this.stopping || this.uploading || this.hasPendingAction },
    get selectedSettings(): AssistantProfile | AssistantModelSettings | undefined {
      const saved = this.savedProfile
      if (this.model?.configured && (!this.connecting || !saved || this.model.profileId === saved.id)) return this.model
      return saved
    },
    get canSend(): boolean {
      return this.sessionReady && !this.profilesLoading && !this.profilesSaving && !this.profileSyncing &&
        !!this.selectedSettings && !this.providerRestoreError &&
        (!conversation.current.providerKey || conversation.current.providerKey === connectionKey(this.selectedSettings)) &&
        !this.busy && !this.pending && !this.modelChange && !!(this.draft.trim() || this.attachments.length)
    },
    get canStop(): boolean { return this.generating || !!this.runningLocal },
    get activeModelId(): string { return conversation.current.modelId || this.selectedSettings?.modelId || '' },
    get reasoningMode(): 'none' | 'toggle' | 'effort' {
      const selected = this.selectedSettings
      if (!selected?.provider) return 'none'
      const settings = { provider: selected.provider, modelId: this.activeModelId, api: selected.api, baseUrl: selected.baseUrl }
      if (isAgnesThinkingChat(settings)) return 'toggle'
      return supportsAssistantReasoning(settings) ? 'effort' : 'none'
    },
    get effortOptions(): EffortOption[] {
      return this.reasoningMode === 'toggle' ? toggleOptions : reasoningOptions
    },
    get activeEffort(): Effort {
      const selected = conversation.current.effort ?? this.selectedSettings?.reasoningEffort
      return this.reasoningMode === 'none' ? 'default' : this.effortOptions.find(option => option.id === selected)?.id ?? 'default'
    },
  })
  const { cards } = state
  let endpoint: Endpoint | undefined
  let connection: Promise<void> | undefined
  let profileSync: Promise<void> | undefined
  let profileLoad: Promise<AssistantProfile[]> | undefined
  let tavilyVersion = 0
  let activeTavilyVersion: number | undefined
  let conversationLoad: Promise<void> | undefined
  let conversationRevision = 0
  let lastSnapshot: string | undefined
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let conversationWrites = Promise.resolve(true)
  let streaming: { controller: AbortController; dispatched: boolean; firstDispatch: boolean } | undefined
  function restoreCards() {
    for (const message of state.messages) {
      for (const part of message.parts) {
        if (part.type !== 'tool') continue
        if (part.question && !part.output) {
          cards[part.toolCallId] = { busy: false, revision: 0, question: part.question }
          continue
        }
        if (part.local && !part.output) {
          cards[part.toolCallId] = { busy: false, revision: 0, local: part.local,
            error: part.local.decision ? t('assistant.verifyLastCall') : undefined }
          continue
        }
        // An interrupted desktop command may already have taken effect. Never dispatch it again on hydration.
        if (!part.output) {
          part.output = { status: 'cancelled', message: t('assistant.previousInterrupted'), approval: part.approval }
          if (!conversation.current.pending) {
            conversation.current.pending = makeTurn({ type: 'tool-result', toolCallId: part.toolCallId, output: part.output })
          }
        }
        cards[part.toolCallId] = { busy: false, revision: 0, local: part.local, plan: { kind: 'result', output: part.output } }
      }
    }
    if (conversation.current.pending) state.error = new Error(t('assistant.previousReplyIncomplete'))
  }
  if (!desktop) restoreCards()

  function loadConversation() {
    if (state.sessionReady) return Promise.resolve()
    if (conversationLoad) return conversationLoad
    state.sessionLoadError = ''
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
      conversation.current = restored
      restoreCards()
      state.sessionReady = true
    })().catch(cause => { state.sessionLoadError = messageFor(cause) })
      .finally(() => { conversationLoad = undefined })
    return conversationLoad
  }

  function persist(replacement?: Conversation) {
    clearTimeout(saveTimer)
    saveTimer = undefined
    conversationWrites = conversationWrites.then(async () => {
      if (!state.sessionReady) return false
      try {
        const current = replacement ?? conversation.current
        if (desktop) {
          const snapshot = serializeConversation(current)
          if (snapshot !== lastSnapshot) {
            conversationRevision = await invoke<number>('assistant_conversation_save', { revision: conversationRevision, snapshot })
            lastSnapshot = snapshot
          }
        } else saveConversation(current)
        state.storageError = ''
        return true
      } catch (cause) {
        state.storageError = messageFor(cause)
        return false
      }
    })
    return conversationWrites
  }

  const unsubscribeConversation = subscribe(conversation, () => {
    if (!state.sessionReady) return
    if (!state.generating) void persist()
    else if (saveTimer === undefined) saveTimer = setTimeout(() => { void persist() }, 250)
  })

  async function assistantFetch(path: string, init?: RequestInit) {
    const address = endpoint
    if (!address) throw new Error(t('assistant.disconnected'))
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${address.token}`)
    let response: Response
    try {
      response = await fetch(new URL(path, address.url), { ...init, headers, redirect: 'error' })
    } catch (error) {
      if (init?.signal?.aborted) throw error
      throw new Error(t('assistant.connectionLost'), { cause: error })
    }
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined)
      const message = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error : t('assistant.httpError', { status: response.status })
      const code = body && typeof body === 'object' && 'code' in body && typeof body.code === 'string' ? body.code : undefined
      throw new AssistantRequestError(message, response.status, code)
    }
    return response
  }

  async function readSettings(init?: RequestInit) {
    const response = await assistantFetch('/api/assistant', init)
    const body = await response.json() as Partial<AssistantModelSettings>
    if (typeof body.model !== 'string' || typeof body.configured !== 'boolean') {
      throw new Error(t('assistant.invalidModelConfig'))
    }
    state.model = {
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
    state.profilesLoading = true
    state.profilesError = ''
    profileLoad = (async () => {
      if (!desktop) {
        const stored = JSON.parse(localStorage.getItem('multi-awe.assistant.profiles.v1') ?? '[]')
        state.profiles = Array.isArray(stored) ? stored : []
      } else {
        const result = await invoke<{ profiles: Array<AssistantProfile & { model?: string }>; activeProfileId: string | null; initialModel?: string }>(
          'assistant_profiles_list', { legacyActiveProfileId: legacyActiveProfileId() },
        )
        state.profiles = result.profiles.map(profile => ({ ...profile, modelId: profile.modelId || profile.model || '' }))
        state.activeProfileId = result.activeProfileId ?? undefined
        state.initialModel = result.initialModel ?? ''
      }
    })().catch(cause => { state.profilesError = messageFor(cause) }).then(() => state.profiles).finally(() => {
      state.profilesLoading = false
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
      const next = state.profiles.filter(item => item.id !== profile.id)
      state.profiles = [...next, profile]
      localStorage.setItem('multi-awe.assistant.profiles.v1', JSON.stringify(state.profiles))
      if (secret) browserSecrets.set(profile.id, secret)
      else if (secret !== undefined) browserSecrets.delete(profile.id)
    }
    state.profiles = [...state.profiles.filter(item => item.id !== saved.id), saved]
    return saved
  }

  async function getProfileSecret(profileId: string) {
    if (!desktop) return browserSecrets.get(profileId)
    return invoke<string | null>('assistant_secret_get', { id: profileId })
  }

  async function activateProfile(profile: AssistantProfile) {
    try {
      const secret = await getProfileSecret(profile.id)
      await readSettings(jsonPost(profileInput(profile, secret ?? '')))
      if (!state.model?.configured) throw new Error(t('assistant.providerKeyRequired'))
      await reconcileProvider()
      state.providerRestoreError = ''
    } catch (cause) {
      state.providerRestoreError = messageFor(cause)
    }
  }

  function syncRunningProfile(profile: AssistantProfile) {
    if (!endpoint) return
    state.profileSyncing = true
    const sync = Promise.resolve(profileSync ?? connection).then(async () => {
      if (endpoint && profileSync === sync) await activateProfile(profile)
    }).finally(() => {
      if (profileSync === sync) {
        profileSync = undefined
        state.profileSyncing = false
      }
    })
    profileSync = sync
  }

  function sameEndpoint(saved: AssistantProfile | undefined, config: AssistantConnection) {
    return saved?.provider === config.provider && saved.baseUrl === config.baseUrl
  }

  async function credentialForDraft(config: AssistantConnection, secret?: string) {
    const saved = state.profiles.find(item => item.id === config.id)
    if (secret !== undefined || !saved || !sameEndpoint(saved, config)) return secret
    return (await getProfileSecret(saved.id)) ?? undefined
  }

  async function listModels(config: AssistantConnection, secret: string | undefined, signal: AbortSignal) {
    const apiKey = await credentialForDraft(config, secret)
    signal.throwIfAborted()
    try {
      const { models } = await invoke<{ models: AssistantCatalogModel[] }>('assistant_provider_request', {
        kind: 'models', request: { provider: config.provider, baseUrl: config.baseUrl, api: config.api, apiKey, profileId: config.id },
      })
      signal.throwIfAborted()
      if (!Array.isArray(models)) throw new Error(t('assistant.missingModelList'))
      return models
    } catch (cause) {
      throw new Error(messageFor(cause), { cause })
    }
  }

  async function testProfile(profile: AssistantProfile, secret?: string) {
    try {
      const apiKey = await credentialForDraft(profile, secret)
      await invoke('assistant_provider_request', { kind: 'test', request: profileInput(profile, apiKey) })
    } catch (cause) {
      throw new Error(messageFor(cause), { cause })
    }
  }

  async function saveModelProfile(profile: AssistantProfile, secret?: string) {
    if (state.busy || state.profilesSaving) throw new Error(t('assistant.waitBeforeSwitching'))
    state.profilesSaving = true
    try {
      await profileLoad
      const existing = state.profiles.find(item => item.id === profile.id)
      const storedKey = secret ?? (existing && !sameEndpoint(existing, profile) ? '' : undefined)
      const saved = await saveProfile(profile, storedKey)
      if (!desktop) localStorage.setItem(activeProfileStorageKey, saved.id)
      state.activeProfileId = saved.id
      state.providerRestoreError = ''
      syncRunningProfile(saved)
      return saved
    } catch (error) {
      throw new Error(t('assistant.providerSaveFailed', { error: messageFor(error) }), { cause: error })
    } finally {
      state.profilesSaving = false
    }
  }

  async function loadTavilySettings(secret?: string) {
    state.tavilyError = ''
    try {
      const { key, configured } = await invoke<TavilySettings>('assistant_tavily_key', { secret })
      state.tavilyKeySaved = !!key
      state.tavilyConfigured = configured
      if (secret !== undefined) tavilyVersion++
    } catch (cause) {
      state.tavilyError = messageFor(cause)
    }
  }

  async function applyTavilyKey() {
    const version = tavilyVersion
    try {
      const { key } = await invoke<TavilySettings>('assistant_tavily_key')
      await assistantFetch('/api/assistant/tavily', jsonPost({ apiKey: key ?? '' }))
      activeTavilyVersion = version
    } catch {
      // Retry applying the locally saved key on the next runtime request.
    }
  }

  async function connect(force = false) {
    if (!desktop) return
    if (profileSync) await profileSync
    if (connection) return connection
    if (!force && endpoint && state.model) {
      if (activeTavilyVersion !== tavilyVersion) await applyTavilyKey()
      return
    }
    state.connecting = true
    state.connectionError = ''
    state.providerRestoreError = ''
    const conversationReady = loadConversation()
    const profilesReady = loadProfiles()
    connection = (async () => {
      try {
        const address = await invoke<Endpoint>('assistant_endpoint')
        const localUrl = new URL(address.url)
        if (localUrl.hostname !== '127.0.0.1' || localUrl.protocol !== 'http:' || !address.token ||
          localUrl.username || localUrl.password) throw new Error(t('assistant.invalidServiceAddress'))
        endpoint = { url: localUrl.origin, token: address.token }
        await readSettings()
        activeTavilyVersion = undefined
        await applyTavilyKey()
        await Promise.all([conversationReady, profilesReady])
        state.providerRestoreError = state.profilesError
        const profile = state.savedProfile
        if (!state.providerRestoreError && profile) {
          await activateProfile(profile)
        } else if (state.model?.configured) {
          await reconcileProvider()
        }
      } catch (error) {
        endpoint = undefined
        state.model = undefined
        state.connectionError = messageFor(error)
      } finally {
        state.connecting = false
        connection = undefined
      }
    })()
    return connection
  }

  function profileInput(profile: AssistantProfile, apiKey?: string) {
    return {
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
    }
  }

  function connectionKey(settings: AssistantProfile | AssistantModelSettings | undefined = state.selectedSettings): string {
    return JSON.stringify([settings?.provider, settings?.baseUrl, settings?.api])
  }

  async function reconcileProvider() {
    if (!state.sessionReady) return
    const next = connectionKey(state.model)
    if (conversation.current.providerKey && conversation.current.providerKey !== next) {
      const previousModel = conversation.current.modelId
      const pending = conversation.current.pending
      if (pending) await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: conversation.current.sessionId }))
      conversation.current.modelId = undefined
      conversation.current.effort = undefined
      if (pending) {
        // A retry after a provider change rebuilds context on the selected endpoint.
        pending.modelId = state.activeModelId
        pending.reasoningEffort = state.activeEffort
        pending.retryGeneration = true
        pending.requestId = crypto.randomUUID()
      }
      if (state.messages.length && previousModel) {
        state.modelChange = { previousModel, model: state.model?.model ?? state.activeModelId }
      }
    }
    if (conversation.current.providerKey || conversation.current.modelId || state.messages.length) conversation.current.providerKey = next
  }

  function selectModel(id: string) {
    const next = id.trim()
    if (!next || next === state.activeModelId || state.busy || conversation.current.pending) return
    const previousModel = state.activeModelId
    conversation.current.modelId = next
    conversation.current.providerKey = connectionKey()
    if (state.reasoningMode === 'none' || (conversation.current.effort && conversation.current.effort !== state.activeEffort)) conversation.current.effort = 'default'
    if (state.messages.length) {
      state.modelChange = { previousModel, model: next }
    }
  }

  function selectEffort(effort: Effort) {
    if (!state.busy && !conversation.current.pending && state.reasoningMode !== 'none' && state.effortOptions.some(option => option.id === effort)) {
      conversation.current.effort = effort
    }
  }

  function selectPermission(mode: PermissionMode) {
    if (!state.busy && !conversation.current.pending) conversation.current.permission = mode
  }

  async function listConversationModels(signal: AbortSignal) {
    const model = state.model
    if (!model?.provider) return []
    const response = await assistantFetch('/api/assistant/models', {
      ...jsonPost({ provider: model.provider, baseUrl: model.baseUrl, api: model.api, profileId: model.profileId }),
      signal,
    }).catch((error: unknown) => {
      if (error instanceof AssistantRequestError && error.status === 404) {
        throw new Error(t('assistant.noModelEndpoint'), { cause: error })
      }
      throw error
    })
    const body = await response.json() as { models?: AssistantCatalogModel[] }
    if (!Array.isArray(body.models)) throw new Error(t('assistant.missingModelList'))
    return body.models
  }

  function resolvePending(plan: Result): Result | undefined {
    const data = plan.output.data as { instanceId?: string; expectedState?: 'running' | 'stopped'; priorPid?: number } | undefined
    if (data?.instanceId && data.expectedState) {
      const runtime = manager.runtime(data.instanceId)
      const name = manager.profiles.find(profile => profile.id === data.instanceId)?.name ?? t('assistant.targetInstance')
      if (runtime?.error || runtime?.state === 'error') {
        return {
          ...plan, details: [plan.details, runtime.error].filter(Boolean).join('\n'),
          output: { ...plan.output, status: 'error', message: `${name} · ${t(runtime.error?.includes('超时') ? 'assistant.operationTimedOut' : 'assistantAction.failed')}`, data: { ...data, state: runtime.state } },
        }
      }
      if (runtime?.state === data.expectedState && (!data.priorPid || data.priorPid !== runtime.mainPid)) {
        return { ...plan, output: { ...plan.output, status: 'ok', message: `${name} · ${t(`status.${data.expectedState}`)}`, data: { ...data, state: runtime.state } } }
      }
    }
  }

  function waitForPending(plan: Result): Promise<Result> {
    const settled = resolvePending(plan)
    if (settled) return Promise.resolve(settled)
    return new Promise(resolve => {
      const stop = subscribeKey(manager, 'snapshot', () => {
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

  const unsubscribeSnapshot = subscribeKey(manager, 'snapshot', () => {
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
    if (state.localIds.includes(id)) return
    for (const message of state.messages) {
      for (const part of message.parts) {
        if (part.type !== 'tool' || part.toolCallId !== id) continue
        if (part.approval && !plan.output.approval) plan.output.approval = part.approval
        part.output = plan.output
        if (card.local) part.local = card.local
      }
    }
    if (continueChat) {
      conversation.current.pending = makeTurn({ type: 'tool-result', toolCallId: id, output: plan.output })
      await runTurn()
    } else await persist()
  }

  async function decideLocal(id: string, decision: LocalDecision | 'status') {
    const card = cards[id]
    if (!card?.local || card.busy || card.plan || (decision === 'status') !== !!card.local.decision) return
    const sessionId = conversation.current.sessionId
    const execution = { stopped: false, dispatched: false }
    state.runningLocal = execution
    if (decision !== 'status') card.local.decision = decision
    cards[id] = { ...card, busy: true, error: undefined }
    let output: AssistantToolOutput
    try {
      if (!await persist()) throw new Error(state.storageError)
      if (!execution.stopped) await connect(decision === 'status')
      if (execution.stopped) {
        output = { status: 'cancelled', message: t('assistant.stoppedLocalRequest') }
      } else {
        execution.dispatched = true
        const response = await assistantFetch('/api/assistant/turn/local', jsonPost({ sessionId, toolCallId: id, decision }))
        output = parseLocalOutput(await response.json())
      }
    } catch (cause) {
      if (execution.stopped) {
        output = { status: 'error', message: t('assistant.stoppedNoReceipt') }
      } else if (cause instanceof AssistantRequestError && cause.code === 'TOOL_CONTEXT_LOST') {
        output = { status: 'error', message: t('assistant.lostCallRecord') }
      } else if (cause instanceof AssistantRequestError &&
          (cause.code === 'LOCAL_DECISION_MISSING' || (cause.status === 403 && decision === 'approve'))) {
        card.local.decision = undefined
        cards[id] = { ...card, busy: false, error: t('assistant.reviewLocalAction') }
        await persist()
        return
      } else {
        if (!execution.dispatched && decision !== 'status') card.local.decision = undefined
        cards[id] = { ...card, busy: false, error: messageFor(cause) }
        await persist()
        return
      }
    } finally {
      state.runningLocal = undefined
    }
    if (execution.stopped) {
      finishStoppedReply()
      if (output.status === 'pending') output = { status: 'error', message: t('assistant.stopPending') }
    }
    await complete(id, { kind: 'result', output }, !execution.stopped)
  }

  async function runDesktopAction(id: string, run: (authorize?: DesktopAuthorizer) => Promise<AssistantPlan>) {
    if (!cards[id]?.requiresApproval) return { plan: await run(), continueChat: true }
    const execution = { stopped: false, dispatched: true }
    const sessionId = conversation.current.sessionId
    state.runningLocal = execution
    const authorize: DesktopAuthorizer = async (operation, confirmed) => {
      if (execution.stopped) throw new Error(t('assistant.stoppedDesktopAction'))
      const response = await assistantFetch('/api/assistant/turn/desktop', jsonPost({ sessionId, toolCallId: id, operation, confirmed }))
      const receipt = v.safeParse(desktopApprovalResponseSchema, await response.json())
      if (!receipt.success) throw new Error(t('assistant.invalidApproval'))
      if (receipt.output.decision !== 'confirm') {
        const part = state.messages.at(-1)?.parts.find(part => part.type === 'tool' && part.toolCallId === id)
        if (part?.type === 'tool') part.approval = receipt.output.approval
        if (!await persist()) throw new Error(state.storageError || t('assistant.approvalSaveFailed'))
      }
      if (execution.stopped) throw new Error(t('assistant.stoppedDesktopAction'))
      return receipt.output
    }
    try {
      const plan = await run(authorize)
      return { plan, continueChat: !execution.stopped }
    } catch (cause) {
      if (!execution.stopped) throw cause
      return { plan: result('cancelled', t('assistant.stoppedDesktopAction')), continueChat: false }
    } finally {
      if (execution.stopped) finishStoppedReply()
      state.runningLocal = undefined
    }
  }

  async function prepare(id: string, input: unknown, requiresApproval?: boolean) {
    if (cards[id]) return
    if (isAssistantQuestion(input)) {
      cards[id] = { busy: false, revision: 0, question: input }
      return
    }
    if (isLocalComputerInput(input)) {
      const local = state.messages.flatMap(message => message.parts).find(part => part.type === 'tool' && part.toolCallId === id)
      if (local?.type !== 'tool' || !local.local) return
      cards[id] = { busy: false, revision: 0, local: local.local }
      return
    }
    cards[id] = { busy: true, revision: 0, requiresApproval }
    let outcome: Awaited<ReturnType<typeof runDesktopAction>>
    try { outcome = await runDesktopAction(id, authorize => prepareAssistantAction(input, !state.localIds.includes(id), authorize)) }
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
      outcome = await runDesktopAction(id, authorize => submitAssistantAction(form, values, !state.localIds.includes(id), authorize))
    } catch (cause) {
      cards[id] = { ...card, busy: false, error: messageFor(cause) }
      return
    }
    await complete(id, outcome.plan, outcome.continueChat)
  }

  function cancel(id: string) {
    const card = cards[id]
    if (card?.local) { void decideLocal(id, 'decline'); return }
    if (card && !card.busy && !card.plan && card.question) { void complete(id, result('cancelled', t('assistant.questionSkipped'))); return }
    if (card && !card.busy && card.plan?.kind === 'form') void complete(id, result('cancelled', t('assistant.actionCanceled')))
  }

  function localAction(action: AssistantAction) {
    if (state.busy) return
    const id = 'local-' + crypto.randomUUID()
    state.localIds.push(id)
    void prepare(id, { action })
  }

  function makeTurn(input: TurnInput): PendingTurn {
    return {
      input, requestId: crypto.randomUUID(), responseId: crypto.randomUUID(),
      historyEnd: state.messages.at(-1)?.id, modelId: state.activeModelId || undefined, reasoningEffort: state.activeEffort,
      permission: conversation.current.permission, dispatched: false,
    }
  }

  async function runTurn(reconnect = false) {
    const turn = conversation.current.pending
    if (!turn || state.generating) return
    const controller = new AbortController()
    const request = { controller, dispatched: false, firstDispatch: turn.dispatched === false }
    streaming = request
    state.generating = true
    state.waitingForRuntime = state.connecting || !state.model?.configured
    state.error = undefined
    const expectedProvider = conversation.current.providerKey
    let tool: Extract<TurnEvent, { type: 'tool' }> | undefined
    let restoreResult = false
    try {
      if (!await persist()) throw new Error(state.storageError)
      controller.signal.throwIfAborted()
      await connect(reconnect)
      controller.signal.throwIfAborted()
      if (!state.model?.configured || state.providerRestoreError) {
        throw new Error(state.providerRestoreError || state.connectionError || t('assistant.configureFirst'))
      }
      if (state.modelChange || (expectedProvider && expectedProvider !== connectionKey())) {
        throw new Error(t('assistant.providerChanged'))
      }
      if (turn.dispatched === false) {
        // A reload after this write must treat the turn as possibly sent.
        turn.dispatched = true
        if (!await persist()) {
          turn.dispatched = false
          throw new Error(state.storageError)
        }
      }
      controller.signal.throwIfAborted()
      state.waitingForRuntime = false
      let answer = state.messages.find(message => message.id === turn.responseId)
      if (!answer) {
        const previous = state.messages.at(-1)
        // Each tool continuation carries the visible reply's start through bounded history saves.
        const createdAt = previous?.role === 'assistant' ? previous.createdAt : Date.now()
        state.messages.push({ id: turn.responseId, role: 'assistant', createdAt, endedAt: null, parts: [] })
        answer = state.messages.at(-1)!
      } else {
        answer.parts = []
        answer.endedAt = null
      }
      const responseIndex = state.messages.findIndex(message => message.id === turn.responseId)
      const historyEnd = turn.retryGeneration ? state.messages[responseIndex - 1]?.id : turn.historyEnd
      request.dispatched = true
      await streamAssistantTurn(turn.requestId, signal => assistantFetch('/api/assistant/turn', {
        ...jsonPost({ sessionId: conversation.current.sessionId, requestId: turn.requestId, modelId: turn.modelId,
          reasoningEffort: turn.reasoningEffort, permission: turn.permission ?? 'manual', history: turnHistory(state.messages, historyEnd),
          input: turn.retryGeneration ? { type: 'retry' } : turn.input }),
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      }), async event => {
        if (event.type === 'text') {
          if (!event.text) return
          const last = answer.parts.at(-1)
          if (last?.type === 'text') last.text += event.text
          else answer.parts.push(event)
        } else if (event.type === 'reasoning-summary') {
          if (!event.text) return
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
          if (tool) throw new Error(t('assistant.multipleActions'))
          tool = event
        }
      })
      controller.signal.throwIfAborted()
      // A stopped tool-result stream can still deliver its final receipt.
      if (conversation.current.pending !== turn) {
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
      conversation.current.pending = undefined
    } catch (cause) {
      if (controller.signal.aborted || conversation.current.pending !== turn) {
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
            await complete(id, { kind: 'result', output: { status: 'error', message: t('assistant.missingReceipt') } }, false)
          }
        }
        turn.retryGeneration = true
        turn.requestId = crypto.randomUUID()
        restoreResult = true
      } else {
        state.error = new Error(messageFor(cause))
        return
      }
    } finally {
      if (streaming === request) {
        await persist()
        streaming = undefined
        state.generating = false
        state.waitingForRuntime = false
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
    if (!state.canSend) return
    conversation.current.modelId = state.activeModelId
    conversation.current.effort = state.activeEffort
    conversation.current.providerKey = connectionKey()
    const text = state.draft.trim()
    const files = [...conversation.current.attachments]
    const turn = makeTurn({ type: 'message', text, attachmentIds: files.map(file => file.id) })
    const parts: Message['parts'] = files.map(file => ({ type: 'attachment', file }))
    if (text) parts.push({ type: 'text', text })
    state.messages.push({ id: crypto.randomUUID(), role: 'user', createdAt: Date.now(), parts })
    conversation.current.pending = turn
    state.draft = ''
    conversation.current.attachments = []
    state.uploadError = ''
    await runTurn()
  }

  async function retry() {
    if (state.busy || state.profilesSaving || state.profileSyncing || state.modelChange || !conversation.current.pending) return
    await runTurn(true)
  }

  function finishStoppedReply() {
    const reply = state.messages.at(-1)
    if (reply?.role === 'assistant') reply.endedAt ??= Date.now()
  }

  async function stop() {
    const current = streaming
    const local = state.runningLocal
    if ((!current && !local) || state.stopping) return
    state.stopping = true
    if (local) local.stopped = true
    const turn = conversation.current.pending
    const input = turn?.input
    const awaitingLocal = input?.type === 'tool-result' && cards[input.toolCallId]?.local
    if (current && (!awaitingLocal || !current.dispatched)) {
      finishStoppedReply()
      current.controller.abort()
    }
    if (current && !current.dispatched) {
      streaming = undefined
      state.generating = false
      state.waitingForRuntime = false
      if (current.firstDispatch && turn) restorePendingDraft(turn)
    }
    conversation.current.pending = undefined
    try {
      if (current?.dispatched || local?.dispatched) {
        await assistantFetch('/api/assistant/turn/abort', jsonPost({ sessionId: conversation.current.sessionId }))
      }
    } catch (cause) { current?.controller.abort(); state.error = new Error(t('assistant.stopUnconfirmed') + messageFor(cause)) }
    finally {
      await persist()
      state.stopping = false
    }
  }

  async function editFailedMessage() {
    const pending = conversation.current.pending
    if (state.busy || pending?.input.type !== 'message') return
    // The failed request may still exist on the server. Restore the edited history on the next turn.
    state.stopping = true
    try {
      if (pending.dispatched !== false) {
        await connect()
        await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: conversation.current.sessionId }))
      }
    }
    catch (cause) { state.error = new Error(messageFor(cause)); return }
    finally { state.stopping = false }
    if (!restorePendingDraft(pending)) return
    conversation.current.pending = undefined
    state.error = undefined
    await persist()
  }

  function restorePendingDraft(turn: PendingTurn) {
    if (turn.input.type !== 'message') return false
    const historyIndex = state.messages.findIndex(message => message.id === turn.historyEnd)
    if (turn.historyEnd && historyIndex < 0) return false
    const userIndex = historyIndex + 1
    const user = state.messages[userIndex]
    if (user?.role !== 'user') return false
    state.draft = [turn.input.text, state.draft].filter(Boolean).join('\n\n')
    conversation.current.attachments = user.parts.flatMap(part => part.type === 'attachment' ? [part.file] : [])
    state.messages.splice(userIndex)
    return true
  }

  async function attach(files: File[]) {
    if (state.busy || conversation.current.pending) return
    state.uploadError = ''
    if (files.length + conversation.current.attachments.length > maxAttachmentsPerMessage) {
      state.uploadError = t('assistant.attachmentLimit')
      return
    }
    if (files.reduce((n, f) => n + f.size, 0) + conversation.current.attachments.reduce((n, f) => n + f.size, 0) > maxAttachmentBytesPerMessage) {
      state.uploadError = t('assistant.attachmentSizeLimit')
      return
    }
    state.uploading = true
    try {
      for (const file of files) conversation.current.attachments.push(await uploadAttachment(assistantFetch, conversation.current.sessionId, file))
    } catch (cause) { state.uploadError = messageFor(cause) }
    finally { state.uploading = false }
  }

  async function removeAttachment(id: string) {
    if (state.busy || conversation.current.pending) return
    state.uploading = true
    try {
      await deleteAttachment(assistantFetch, conversation.current.sessionId, id)
      conversation.current.attachments = conversation.current.attachments.filter(file => file.id !== id)
      state.uploadError = ''
    } catch (cause) { state.uploadError = messageFor(cause) }
    finally { state.uploading = false }
  }

  async function preview(file: AssistantAttachment) {
    const sessionId = conversation.current.sessionId
    await connect()
    return loadAttachmentPreview(assistantFetch, sessionId, file.id)
  }

  async function reset(keepSelectedModel = false) {
    if (state.busy || !state.sessionReady) return
    const previous = conversation.current
    const nextModelId = keepSelectedModel ? conversation.current.modelId : undefined
    const next = { ...newConversation(), modelId: nextModelId, providerKey: nextModelId ? connectionKey() : undefined }
    state.uploading = true
    try {
      if (!await persist(next)) return
      conversation.current = next
      state.modelChange = undefined
      for (const id of Object.keys(cards)) delete cards[id]
      state.localIds = []
      state.error = undefined
      state.uploadError = ''
      if (endpoint || previous.attachments.length ||
          previous.messages.some(message => message.parts.some(part => part.type === 'attachment'))) {
        await connect()
        await assistantFetch('/api/assistant/turn/reset', jsonPost({ sessionId: previous.sessionId }))
        await clearAttachments(assistantFetch, previous.sessionId)
      }
    } catch (cause) { state.uploadError = t('assistant.chatCleanupFailed') + messageFor(cause) }
    finally { state.uploading = false }
  }

  function dispose() {
    unsubscribeConversation()
    unsubscribeSnapshot()
    clearTimeout(saveTimer)
  }

  return Object.assign(state, {
    connect, loadConversation, send, retry, stop, reset, submit, cancel, localAction, attach, removeAttachment, preview, editFailedMessage,
    loadTavilySettings, selectModel, selectEffort, selectPermission, listConversationModels, loadProfiles, saveModelProfile,
    testProfile, listModels, dispose,
  })
}

export const { getStore: getAssistantStore, useStore: useAssistantStore } = bindStore(createAssistantStore)
