import { createAnthropic } from '@ai-sdk/anthropic'
import { getProviderConfig } from '@mastra/core/llm'
import { supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { createAssistant, type AssistantRuntimeOptions } from './agent.ts'

export const modelSchema = z.string().trim().max(256).regex(
  /^[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*)*$/,
  '请填写 provider/model 格式的模型名称。',
)
const providerSchema = z.string().trim().max(128).regex(
  /^[a-z0-9][a-z0-9._-]*$/,
  '供应商名称只能包含小写字母、数字、点、下划线和连字符。',
)
export const modelIdSchema = z.string().trim().min(1).max(240).regex(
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

function credentialNames(model: string): string[] | undefined {
  const providerId = model.slice(0, model.indexOf('/'))
  const provider = getProviderConfig(providerId)
  if (provider?.apiKeyEnvVar !== undefined) return [provider.apiKeyEnvVar].flat().filter(Boolean)
  if (providerId === 'mastra') return ['MASTRA_GATEWAY_API_KEY']
  return undefined
}

type ApiMode = 'chat' | 'responses' | 'anthropic-messages'
export type ModelSettings = {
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

export function splitModel(model: string) {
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

export function isAnthropicMessages(settings: ModelSettings) {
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

export function modelConfig(settings: ModelSettings, apiKey: string, requestThinkingDisplay = false) {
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

export function runtimeOptions(settings: ModelSettings): AssistantRuntimeOptions {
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

async function testModelConnection(candidate: ModelSettings, key: string) {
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

type ActiveModel = { settings: ModelSettings; apiKey: string }

export function canUseModel(settings: ModelSettings, key: string) {
  if (!settings.model) return false
  if (settings.baseUrl) return true
  const names = credentialNames(settings.model)
  return !!names && (!!key || names.length === 0 || names.some(name => !!process.env[name]))
}

export function resolveProviderSettings(value: unknown, active?: ActiveModel): ActiveModel | { error: string } {
  const input = settingsSchema.safeParse(value).data
  if (!input) return { error: '请提供有效的供应商、模型、API 地址和 API 密钥。' }
  let candidate: ModelSettings
  try {
    candidate = normalizeSettings(input)
  } catch (error) {
    return { error: error instanceof Error ? error.message : '模型配置无效。' }
  }
  if (!candidate.baseUrl && !credentialNames(candidate.model)) {
    return { error: '自定义供应商必须填写 API 地址。' }
  }
  if (candidate.reasoningEffort && !supportsAssistantReasoning(candidate)) {
    return { error: '当前模型和 API 协议不支持设置推理强度。' }
  }
  const sameEndpoint = active && active.settings.profileId === candidate.profileId &&
    active.settings.provider === candidate.provider && active.settings.baseUrl === candidate.baseUrl
  const apiKey = input.apiKey ?? (sameEndpoint ? active.apiKey : '')
  if (!canUseModel(candidate, apiKey)) return { error: '请提供有效的模型、API 地址和 API 密钥。' }
  return { settings: candidate, apiKey }
}

export function createProviderRoutes(getActive: () => ActiveModel | undefined = () => undefined, skipConnectionTest = false) {
  const routes = new Hono()
  routes.post('/models', bodyLimit({ maxSize: 16_384 }), async (context) => {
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
    const active = getActive()
    const settings = active?.settings
    const sameEndpoint = settings?.profileId === input.profileId && settings?.provider === input.provider &&
      settings.baseUrl === baseUrl && isAnthropicMessages(settings) === anthropic
    const activeKey = active && sameEndpoint ? active.apiKey : ''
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
  routes.post('/test', bodyLimit({ maxSize: 16_384 }), async context => {
    const candidate = resolveProviderSettings(await context.req.json().catch(() => null), getActive())
    if ('error' in candidate) return context.json(candidate, 400)
    try {
      if (!skipConnectionTest) await testModelConnection(candidate.settings, candidate.apiKey)
    } catch {
      return context.json({ error: '模型验证失败，请检查模型名称、API 密钥、网络和高级参数。' }, 400)
    }
    return context.json({ ok: true })
  })
  return routes
}
