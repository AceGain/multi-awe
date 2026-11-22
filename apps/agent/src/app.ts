import { timingSafeEqual } from 'node:crypto'
import { createAnthropic } from '@ai-sdk/anthropic'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { chatRoute } from '@mastra/ai-sdk'
import { Mastra } from '@mastra/core'
import { getProviderConfig } from '@mastra/core/llm'
import { MastraServer, type HonoBindings, type HonoVariables } from '@mastra/hono'
import { createAssistant, type AssistantRuntimeOptions } from './agent.ts'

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
const settingsSchema = z.strictObject({
  profileId: z.string().uuid().optional(),
  profileName: z.string().trim().max(128).optional(),
  model: z.string().trim().max(256).optional(),
  provider: providerSchema.optional(),
  modelId: modelIdSchema.optional(),
  baseUrl: baseUrlSchema.optional(),
  api: z.enum(['chat', 'responses', 'anthropic-messages']).optional(),
  apiKey: z.string().trim().max(8192).optional(),
  temperature: temperatureSchema.optional(),
  maxOutputTokens: z.number().int().min(1).max(131072).optional(),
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

function modelConfig(settings: ModelSettings, apiKey: string) {
  if (settings.api === 'anthropic-messages') {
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

function runtimeOptions(settings: ModelSettings): AssistantRuntimeOptions {
  return {
    maxSteps: settings.maxSteps,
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
}

export async function createAssistantApp({ token, initialModel, testModel }: AssistantAppOptions) {
  if (!token) throw new Error('助手服务需要桌面端的认证凭据。')

  const initial = modelSchema.safeParse(initialModel).data
  let settings: ModelSettings = initial
    ? { ...splitModel(initial), model: initial }
    : { model: '', provider: '', modelId: '' }
  let apiKey = ''
  const canUseModel = (candidate = settings, key = apiKey) => {
    if (!candidate.model) return false
    if (candidate.baseUrl) return true
    const names = credentialNames(candidate.model)
    return !!names && (!!key || names.length === 0 || names.some((name) => !!process.env[name]))
  }
  const config = () => ({ ...settings, configured: canUseModel() })
  const assistant = createAssistant(testModel ?? (() => {
    if (!canUseModel()) throw new Error('请先在助手页面配置模型和认证。')
    return modelConfig(settings, apiKey)
  }), () => runtimeOptions(settings))

  async function validateModel(candidate: ModelSettings, key: string) {
    if (!canUseModel(candidate, key)) throw new Error('请提供有效的模型、API 地址和 API 密钥。')
    if (testModel) return
    await createAssistant(modelConfig(candidate, key)).generate('Reply with OK.', {
      maxSteps: 1,
      toolChoice: 'none',
      modelSettings: { maxOutputTokens: 1 },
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
        onError: () => '模型请求失败。请检查模型名称、API 密钥和网络。',
      })],
    },
  })

  const app = new Hono<{ Bindings: HonoBindings; Variables: HonoVariables }>()
  const authorization = Buffer.from(`Bearer ${token}`)
  app.use('*', async (context, next) => {
    const origin = context.req.header('Origin')
    if (origin && !allowedOrigins.has(origin)) return context.json({ error: '助手服务仅接受桌面应用的请求。' }, 403)
    context.header('Cache-Control', 'no-store')
    return next()
  })
  app.use('*', cors({
    origin: (origin) => allowedOrigins.has(origin) ? origin : undefined,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
  }))
  app.use('*', async (context, next) => {
    if (!equalAuthorization(context.req.header('Authorization'), authorization)) {
      return context.json({ error: '助手服务的连接凭据无效。' }, 401)
    }
    const { method, path } = context.req
    if ((path === '/api/assistant' && (method === 'GET' || method === 'POST')) ||
        (path === '/api/chat' && method === 'POST')) return next()
    return context.json({ error: '助手服务没有此接口。' }, 404)
  })
  app.get('/api/assistant', (context) => context.json(config()))
  app.post('/api/assistant', bodyLimit({ maxSize: 16_384 }), async (context) => {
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
    const sameProfile = settings.profileId === candidate.profileId
    const sameEndpoint = sameProfile && settings.provider === candidate.provider && settings.baseUrl === candidate.baseUrl
    const nextApiKey = input.data.apiKey ?? (sameEndpoint ? apiKey : '')
    try {
      await validateModel(candidate, nextApiKey)
    } catch (_error) {
      return context.json({ error: '模型验证失败，请检查模型名称、API 密钥和网络。' }, 400)
    }
    settings = candidate
    apiKey = nextApiKey
    return context.json(config())
  })
  app.use('/api/chat', bodyLimit({ maxSize: 2_097_152 }), async (context, next) => {
    if (!canUseModel()) return context.json({ error: '请先在助手页面配置模型和认证。' }, 409)
    const input = chatRequestSchema.safeParse(await context.req.raw.clone().json().catch(() => null))
    if (!input.success) return context.json({ error: '对话消息无效或超出长度限制。' }, 400)
    return next()
  })
  app.onError((_error, context) => context.json({ error: '助手服务处理请求失败。' }, 500))

  await new MastraServer({ app, mastra, prefix: '/mastra-internal' }).init()
  return app
}
