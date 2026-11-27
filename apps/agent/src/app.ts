import { timingSafeEqual } from 'node:crypto'
import { createAnthropic } from '@ai-sdk/anthropic'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { chatRoute } from '@mastra/ai-sdk'
import { Mastra } from '@mastra/core'
import { createTavilySearchTool } from '@mastra/tavily'
import { getProviderConfig } from '@mastra/core/llm'
import { MastraServer, type HonoBindings, type HonoVariables } from '@mastra/hono'
import { isAgnesThinkingChat, supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { createAssistant, type AssistantRuntimeOptions } from './agent.ts'
import { createAttachmentStore, isAttachmentRoute } from './attachments.ts'
import { invalidDesktopInput, validateDesktopProposals } from './desktop-tools.ts'
import { createTurnRoutes } from './turns.ts'

const allowedOrigins = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'http://localhost:1420',
  'http://127.0.0.1:1420',
])

const modelSchema = z.string().trim().max(256).regex(
  /^[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*)*$/,
  '请填写 provider/model 格式的模型名称。',
)
const providerSchema = z.string().trim().max(128).regex(
  /^[a-z0-9][a-z0-9._-]*$/,
  '供应商名称只能包含小写字母、数字、点、下划线和连字符。',
)
const modelIdSchema = z.string().trim().min(1).max(240).regex(
  /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]*$/,
  '模型名称包含无效字符。',
)
const baseUrlSchema = z.string().trim().max(2048).url().refine((value) => {
  const protocol = new URL(value).protocol
  return protocol === 'http:' || protocol === 'https:'
}, 'API 地址必须使用 HTTP 或 HTTPS。')
const temperatureSchema = z.number().finite().min(0).max(2)
const probabilitySchema = z.number().finite().min(0).max(1)
const penaltySchema = z.number().finite().min(-2).max(2)
const apiSchema = z.enum(['chat', 'responses', 'anthropic-messages'])
const apiKeySchema = z.string().trim().max(8192)
const settingsSchema = z.strictObject({
  profileId: z.string().uuid().optional(),
  profileName: z.string().trim().max(128).optional(),
  model: z.string().trim().max(256).optional(),
  provider: providerSchema.optional(),
  modelId: modelIdSchema.optional(),
  baseUrl: baseUrlSchema.optional(),
  api: apiSchema.optional(),
  apiKey: apiKeySchema.optional(),
  temperature: temperatureSchema.optional(),
  maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  topP: probabilitySchema.optional(),
  topK: z.number().int().min(0).max(10000).optional(),
  presencePenalty: penaltySchema.optional(),
  frequencyPenalty: penaltySchema.optional(),
  stopSequences: z.array(z.string().trim().min(1).max(128)).max(8).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).optional(),
  maxSteps: z.number().int().min(1).max(50).optional(),
})

const modelCatalogSchema = z.strictObject({
  profileId: z.string().uuid().optional(),
  provider: providerSchema,
  baseUrl: baseUrlSchema.optional(),
  api: apiSchema.optional(),
  apiKey: apiKeySchema.optional(),
})
const modelPageSchema = z.object({
  data: z.array(z.unknown()),
  has_more: z.boolean().optional(),
  last_id: z.string().max(512).nullish(),
})
const catalogModelSchema = z.object({
  id: modelIdSchema,
  display_name: z.unknown().optional(),
  name: z.unknown().optional(),
})
const catalogDefaults = new Map([
  ['openai', { baseUrl: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' }],
  ['anthropic', { baseUrl: 'https://api.anthropic.com/v1', envKey: 'ANTHROPIC_API_KEY' }],
])
const catalogError = '无法读取供应商的模型列表，可手动填写模型 ID。'
const catalogTimeout = '读取模型列表超时，请检查网络后重试，或手动填写模型 ID。'
const catalogLimit = 500

const chatRequestSchema = z.strictObject({
  id: z.string().max(256).optional(),
  trigger: z.enum(['submit-message', 'regenerate-message']).optional(),
  messageId: z.string().max(256).optional(),
  messages: z.array(z.looseObject({
    role: z.enum(['user', 'assistant']),
    parts: z.array(z.looseObject({ type: z.string() })).max(256),
  })).min(1).max(500),
})

function equalAuthorization(presented: string | undefined, expected: Buffer) {
  const candidate = Buffer.from(presented ?? '')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

function credentialNames(model: string): string[] | undefined {
  const providerId = model.slice(0, model.indexOf('/'))
  const provider = getProviderConfig(providerId)
  if (provider?.apiKeyEnvVar !== undefined) return [provider.apiKeyEnvVar].flat().filter(Boolean)
  if (providerId === 'mastra') return ['MASTRA_GATEWAY_API_KEY']
  return undefined
}

type ApiMode = 'chat' | 'responses' | 'anthropic-messages'
type ModelSettings = {
  model: string
  provider: string
  modelId: string
  profileId?: string
  profileName?: string
  baseUrl?: string
  api?: ApiMode
  temperature?: number
  maxOutputTokens?: number
  reasoningEffort?: 'low' | 'medium' | 'high'
  topP?: number
  topK?: number
  presencePenalty?: number
  frequencyPenalty?: number
  stopSequences?: string[]
  seed?: number
  maxRetries?: number
  timeoutMs?: number
  maxSteps?: number
}

function splitModel(model: string) {
  const separator = model.indexOf('/')
  return { provider: model.slice(0, separator), modelId: model.slice(separator + 1) }
}

function normalizeSettings(input: z.infer<typeof settingsSchema>): ModelSettings {
  const provider = input.provider
  const modelId = input.modelId ?? (provider ? input.model : undefined)
  const model = provider && modelId ? `${provider}/${modelId}` : input.model
  const parsed = modelSchema.safeParse(model)
  if (!parsed.success) throw new Error('请提供 provider、模型名称，或填写完整的 provider/model。')
  const parts = splitModel(parsed.data)
  return {
    model: parsed.data,
    provider: parts.provider,
    modelId: parts.modelId,
    profileId: input.profileId,
    profileName: input.profileName,
    baseUrl: input.baseUrl?.replace(/\/+$/, '') || undefined,
    api: input.api,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
    reasoningEffort: input.reasoningEffort,
    topP: input.topP,
    topK: input.topK,
    presencePenalty: input.presencePenalty,
    frequencyPenalty: input.frequencyPenalty,
    stopSequences: input.stopSequences,
    seed: input.seed,
    maxRetries: input.maxRetries,
    timeoutMs: input.timeoutMs,
    maxSteps: input.maxSteps,
  }
}

function isAnthropicMessages(settings: ModelSettings) {
  return settings.api === 'anthropic-messages' || (!settings.api && !settings.baseUrl && settings.provider === 'anthropic')
}

async function readModelPage(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let body = ''
  let bytes = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 1_048_576) {
      await reader.cancel()
      return undefined
    }
    body += decoder.decode(value, { stream: true })
  }
  return modelPageSchema.safeParse(JSON.parse(body + decoder.decode())).data
}

function catalogResponseError(status: number) {
  switch (status) {
    case 401:
    case 403:
      return '供应商拒绝了模型列表请求，请检查 API 密钥和访问权限。'
    case 404:
      return '供应商的模型列表接口不存在，请检查 API 基础地址，或手动填写模型 ID。'
    case 429:
      return '供应商已达到请求或额度限制，请稍后重试，或手动填写模型 ID。'
    default:
      return catalogError
  }
}

async function fetchModelCatalog(url: URL, provider: string, anthropic: boolean, key: string): Promise<
  { models: { id: string; label?: string }[] } | { error: string }
> {
  const headers = new Headers({ Accept: 'application/json' })
  if (anthropic) {
    headers.set('anthropic-version', '2023-06-01')
    if (key) headers.set('x-api-key', key)
    url.searchParams.set('limit', '100')
  } else if (key) {
    headers.set('Authorization', 'Bearer ' + key)
  }
  const signal = AbortSignal.timeout(10_000)
  const models = new Map<string, { id: string; label?: string }>()
  const cursors = new Set<string>()
  const maxPages = anthropic ? 3 : 1
  for (let pageNumber = 0; pageNumber < maxPages && models.size < catalogLimit; pageNumber++) {
    const response = await fetch(url, { headers, signal, redirect: 'error' }).catch(() => undefined)
    if (!response) {
      return { error: signal.aborted ? catalogTimeout : '无法连接供应商，请检查网络和 API 基础地址。' }
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return { error: catalogResponseError(response.status) }
    }
    const page = await readModelPage(response).catch(() => undefined)
    if (!page) return { error: signal.aborted ? catalogTimeout : catalogError }
    for (const item of page.data) {
      const model = catalogModelSchema.safeParse(item).data
      if (!model || models.has(model.id) || !modelSchema.safeParse(provider + '/' + model.id).success) continue
      const name = model.display_name ?? model.name
      const label = typeof name === 'string' ? name.trim().slice(0, 128) : ''
      models.set(model.id, { id: model.id, label: label || undefined })
      if (models.size >= catalogLimit) break
    }
    if (!anthropic || !page.has_more || !page.last_id || cursors.has(page.last_id)) break
    cursors.add(page.last_id)
    url.searchParams.set('after_id', page.last_id)
  }
  return { models: [...models.values()] }
}

function modelConfig(settings: ModelSettings, apiKey: string, requestThinkingDisplay = false) {
  if (settings.api === 'anthropic-messages' || ((settings.reasoningEffort || requestThinkingDisplay) && isAnthropicMessages(settings))) {
    return createAnthropic({
      apiKey: apiKey || undefined,
      baseURL: settings.baseUrl,
      name: `${settings.provider}.messages`,
    }).messages(settings.modelId)
  }
  if (!settings.baseUrl && !settings.api && !apiKey) return settings.model
  return {
    id: settings.model as `${string}/${string}`,
    url: settings.baseUrl,
    apiKey: apiKey || undefined,
    api: settings.api,
  }
}

// Mastra uses the same reasoning part type for summaries and provider thinking text.
function reasoningDisplayProtocol(settings: ModelSettings) {
  if (isAgnesThinkingChat(settings)) return 'agnes-chat'
  if (isAnthropicMessages(settings) && supportsAssistantReasoning(settings)) return 'anthropic-messages'
  if ((settings.api === 'responses' && (settings.baseUrl || settings.provider === 'openai')) ||
      (!settings.api && !settings.baseUrl && settings.provider === 'openai')) return 'responses'
}

function withReasoningDisplay(
  settings: ModelSettings, protocol: ReturnType<typeof reasoningDisplayProtocol>,
  providerOptions: AssistantRuntimeOptions['providerOptions'], enableThinking: boolean,
): AssistantRuntimeOptions['providerOptions'] {
  if (protocol === 'agnes-chat' && enableThinking) {
    return { ...providerOptions, [settings.provider]: { chat_template_kwargs: { enable_thinking: true } } }
  }
  if (protocol === 'responses' && supportsAssistantReasoning(settings) && !/^(?:o1|o3-mini)(?:-|$)/i.test(settings.modelId)) {
    return { openai: { ...providerOptions?.openai, reasoningSummary: 'auto' } }
  }
  // Claude 4.x defaults to thinking off. Keep that default when no effort was selected.
  if (protocol === 'anthropic-messages' && (settings.reasoningEffort || /^claude-\w+-5(?:-|$)/i.test(settings.modelId))) {
    return { anthropic: { ...providerOptions?.anthropic, thinking: { type: 'adaptive', display: 'summarized' } } }
  }
  return providerOptions
}

function runtimeOptions(settings: ModelSettings): AssistantRuntimeOptions {
  const effort = settings.reasoningEffort
  const providerOptions = effort && supportsAssistantReasoning(settings)
    ? isAnthropicMessages(settings)
      ? { anthropic: { effort, thinking: { type: 'adaptive' as const } } }
      : { openai: { reasoningEffort: effort } }
    : undefined
  return {
    maxSteps: settings.maxSteps,
    providerOptions,
    modelSettings: {
      temperature: settings.temperature,
      maxOutputTokens: settings.maxOutputTokens,
      topP: settings.topP,
      topK: settings.topK,
      presencePenalty: settings.presencePenalty,
      frequencyPenalty: settings.frequencyPenalty,
      stopSequences: settings.stopSequences,
      seed: settings.seed,
      maxRetries: settings.maxRetries,
      timeout: settings.timeoutMs ? { totalMs: settings.timeoutMs } : undefined,
    },
  }
}

interface AssistantAppOptions {
  token: string
  initialModel?: string
  testModel?: Parameters<typeof createAssistant>[0]
  attachmentRoot?: string
  tavilyApiBaseURL?: string
}

export async function createAssistantApp({ token, initialModel, testModel, attachmentRoot, tavilyApiBaseURL }: AssistantAppOptions) {
  if (!token) throw new Error('助手服务需要桌面端的认证凭据。')

  const initial = modelSchema.safeParse(initialModel).data
  let settings: ModelSettings = initial
    ? { ...splitModel(initial), model: initial }
    : { model: '', provider: '', modelId: '' }
  let apiKey = ''
  let tavilyKey = ''
  const tavilySearch = (key?: string) => createTavilySearchTool({ apiKey: key || undefined, apiBaseURL: tavilyApiBaseURL })
  let searchTool = tavilySearch()
  const canUseModel = (candidate = settings, key = apiKey) => {
    if (!candidate.model) return false
    if (candidate.baseUrl) return true
    const names = credentialNames(candidate.model)
    return !!names && (!!key || names.length === 0 || names.some((name) => !!process.env[name]))
  }
  const config = () => ({ ...settings, configured: canUseModel() })
  const assistant = createAssistant(testModel ?? (() => {
    if (!canUseModel()) throw new Error('请先在「设置 → AI 供应商」中配置模型和 API 密钥。')
    return modelConfig(settings, apiKey)
  }), () => runtimeOptions(settings))

  async function testModelConnection(candidate: ModelSettings, key: string) {
    if (testModel) return
    const options = runtimeOptions(candidate)
    await createAssistant(modelConfig(candidate, key)).generate('Reply with OK.', {
      maxSteps: 1,
      activeTools: [],
      toolChoice: 'none',
      providerOptions: options.providerOptions,
      modelSettings: {
        ...options.modelSettings,
        maxOutputTokens: Math.min(candidate.maxOutputTokens ?? 128, 128),
        maxRetries: 0,
        timeout: { totalMs: Math.min(candidate.timeoutMs ?? 30_000, 30_000) },
      },
    })
  }

  const mastra = new Mastra({
    logger: false,
    agents: { 'multi-awe-assistant': assistant },
    server: {
      apiRoutes: [chatRoute({
        path: '/api/chat',
        agent: 'multi-awe-assistant',
        version: 'v7',
        experimentalTransform: validateDesktopProposals,
        onError: error => error === invalidDesktopInput ? invalidDesktopInput : '模型请求失败。请检查模型名称、API 密钥和网络。',
      })],
    },
  })

  const app = new Hono<{ Bindings: HonoBindings; Variables: HonoVariables }>()
  const attachments = createAttachmentStore(attachmentRoot)
  const authorization = Buffer.from(`Bearer ${token}`)
  app.use('*', async (context, next) => {
    const origin = context.req.header('Origin')
    if (origin && !allowedOrigins.has(origin)) return context.json({ error: '助手服务仅接受桌面应用的请求。' }, 403)
    context.header('Cache-Control', 'no-store')
    return next()
  })
  app.use('*', cors({
    origin: (origin) => allowedOrigins.has(origin) ? origin : undefined,
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
  }))
  app.use('*', async (context, next) => {
    if (!equalAuthorization(context.req.header('Authorization'), authorization)) {
      return context.json({ error: '助手服务的连接凭据无效。' }, 401)
    }
    const { method, path } = context.req
    if ((path === '/api/assistant' && (method === 'GET' || method === 'POST')) ||
        (path === '/api/assistant/tavily' && method === 'POST') ||
        (path === '/api/assistant/test' && method === 'POST') ||
        (path === '/api/assistant/models' && method === 'POST') ||
        (method === 'POST' && ['/api/assistant/turn', '/api/assistant/turn/abort', '/api/assistant/turn/reset', '/api/assistant/turn/local', '/api/assistant/turn/desktop', '/api/chat'].includes(path)) ||
        isAttachmentRoute(path, method)) return next()
    return context.json({ error: '助手服务没有此接口。' }, 404)
  })
  app.route('/api/assistant/attachments', attachments.routes)
  const turns = createTurnRoutes((selection) => {
    if (!canUseModel()) throw new HTTPException(409, { message: '请先在设置中配置 AI 供应商。' })
    const modelId = selection.modelId ?? settings.modelId
    if (!modelIdSchema.safeParse(modelId).success || !modelSchema.safeParse(settings.provider + '/' + modelId).success) {
      throw new HTTPException(400, { message: '模型标识无效。' })
    }
    const candidate = { ...settings, modelId, model: settings.provider + '/' + modelId }
    const protocol = reasoningDisplayProtocol(candidate)
    const enableThinking = selection.reasoningEffort === 'enabled'
    if (enableThinking && protocol !== 'agnes-chat') throw new HTTPException(400, { message: '当前模型或协议不支持此思考模式。' })
    candidate.reasoningEffort = selection.reasoningEffort === 'default' || selection.reasoningEffort === 'enabled' ? undefined
      : selection.reasoningEffort ?? (supportsAssistantReasoning(candidate) ? settings.reasoningEffort : undefined)
    if (candidate.reasoningEffort && !supportsAssistantReasoning(candidate)) throw new HTTPException(400, { message: '当前模型或协议不支持设置推理强度。' })
    const options = runtimeOptions(candidate)
    const providerOptions = withReasoningDisplay(candidate, protocol, options.providerOptions, enableThinking)
    return {
      settings: candidate,
      searchTool: () => searchTool,
      model: testModel ?? modelConfig(candidate, apiKey, protocol === 'anthropic-messages' && !!providerOptions?.anthropic),
      options: { ...options, providerOptions },
      reviewProviderOptions: options.providerOptions,
      reasoningDisplay: protocol === 'agnes-chat' ? 'thinking' : protocol ? 'summary' : undefined,
    }
  }, attachments)
  app.route('/api/assistant/turn', turns.routes)
  app.get('/api/assistant', (context) => context.json(config()))
  app.post('/api/assistant/tavily', bodyLimit({ maxSize: 16_384 }), async context => {
    const input = z.strictObject({ apiKey: z.string().trim().max(2048) }).safeParse(await context.req.json().catch(() => null))
    if (!input.success) return context.json({ error: 'Tavily 密钥无效。' }, 400)
    if (input.data.apiKey !== tavilyKey) {
      tavilyKey = input.data.apiKey
      searchTool = tavilySearch(tavilyKey)
    }
    return context.json({ configured: !!(tavilyKey || process.env.TAVILY_API_KEY) })
  })
  app.post('/api/assistant/models', bodyLimit({ maxSize: 16_384 }), async (context) => {
    const input = modelCatalogSchema.safeParse(await context.req.json().catch(() => null)).data
    if (!input) return context.json({ error: '请检查供应商、API 地址和 API 密钥。' }, 400)
    const baseUrl = input.baseUrl?.replace(/\/+$/, '')
    const official = baseUrl ? undefined : catalogDefaults.get(input.provider)
    const endpoint = input.baseUrl ?? official?.baseUrl
    if (!endpoint) return context.json({ error: '请填写供应商的 API 地址，或手动填写模型 ID。' }, 400)
    const url = new URL(endpoint)
    if (url.username || url.password) {
      return context.json({ error: '请在 API 密钥字段填写凭据。' }, 400)
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/models'
    url.hash = ''
    const anthropic = baseUrl ? input.api === 'anthropic-messages' : input.provider === 'anthropic'
    const sameEndpoint = settings.profileId === input.profileId && settings.provider === input.provider &&
      settings.baseUrl === baseUrl && isAnthropicMessages(settings) === anthropic
    const activeKey = sameEndpoint ? apiKey : ''
    const envKey = official ? process.env[official.envKey] : undefined
    const key = input.apiKey ?? (activeKey || envKey || '')
    if (official && !key) return context.json({ error: '请填写供应商的 API 密钥。' }, 400)
    try {
      const catalog = await fetchModelCatalog(url, input.provider, anthropic, key)
      if ('error' in catalog) return context.json(catalog, 502)
      return context.json(catalog)
    } catch {
      return context.json({ error: catalogError }, 502)
    }
  })
  app.on('POST', ['/api/assistant', '/api/assistant/test'], bodyLimit({ maxSize: 16_384 }), async (context) => {
    const input = settingsSchema.safeParse(await context.req.json().catch(() => null))
    if (!input.success) return context.json({ error: '请提供有效的供应商、模型、API 地址和 API 密钥。' }, 400)
    let candidate: ModelSettings
    try {
      candidate = normalizeSettings(input.data)
    } catch (error) {
      return context.json({ error: error instanceof Error ? error.message : '模型配置无效。' }, 400)
    }
    if (!candidate.baseUrl && !credentialNames(candidate.model)) {
      return context.json({ error: '自定义供应商必须填写 API 地址。' }, 400)
    }
    if (candidate.reasoningEffort && !supportsAssistantReasoning(candidate)) {
      return context.json({ error: '当前模型和 API 协议不支持设置推理强度。' }, 400)
    }
    const sameProfile = settings.profileId === candidate.profileId
    const sameEndpoint = sameProfile && settings.provider === candidate.provider && settings.baseUrl === candidate.baseUrl
    const nextApiKey = input.data.apiKey ?? (sameEndpoint ? apiKey : '')
    if (!canUseModel(candidate, nextApiKey)) {
      return context.json({ error: '请提供有效的模型、API 地址和 API 密钥。' }, 400)
    }
    if (context.req.path === '/api/assistant/test') {
      try {
        await testModelConnection(candidate, nextApiKey)
      } catch {
        return context.json({ error: '模型验证失败，请检查模型名称、API 密钥、网络和高级参数。' }, 400)
      }
      return context.json({ ok: true })
    }
    settings = candidate
    apiKey = nextApiKey
    return context.json(config())
  })
  app.use('/api/chat', bodyLimit({ maxSize: 2_097_152 }), async (context, next) => {
    if (!canUseModel()) return context.json({ error: '请先在「设置 → AI 供应商」中配置模型和 API 密钥。' }, 409)
    const input = chatRequestSchema.safeParse(await context.req.raw.clone().json().catch(() => null))
    if (!input.success) return context.json({ error: '对话消息无效或超出长度限制。' }, 400)
    return next()
  })
  app.onError((error, context) => error instanceof HTTPException
    ? context.json({ error: error.message }, error.status)
    : context.json({ error: '助手服务处理请求失败。' }, 500))

  await new MastraServer({ app, mastra, prefix: '/mastra-internal' }).init()
  return Object.assign(app, { close: turns.close })
}
