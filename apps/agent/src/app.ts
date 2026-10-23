import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { chatRoute } from '@mastra/ai-sdk'
import { Mastra } from '@mastra/core'
import { createTavilySearchTool } from '@mastra/tavily'
import { MastraServer, type HonoBindings, type HonoVariables } from '@mastra/hono'
import { isAgnesThinkingChat, supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { createAssistant, type AssistantRuntimeOptions } from './agent.ts'
import { createAttachmentStore, isAttachmentRoute } from './attachments.ts'
import { invalidDesktopInput, validateDesktopProposals } from './desktop-tools.ts'
import { createTurnRoutes } from './turns.ts'
import {
  canUseModel, createProviderRoutes, isAnthropicMessages, modelConfig, modelIdSchema, modelSchema,
  resolveProviderSettings, runtimeOptions, splitModel, type ModelSettings,
} from './provider.ts'

const allowedOrigins = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'http://localhost:1420',
  'http://127.0.0.1:1420',
])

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
  const config = () => ({ ...settings, configured: canUseModel(settings, apiKey) })
  const assistant = createAssistant(testModel ?? (() => {
    if (!canUseModel(settings, apiKey)) throw new Error('请先在「设置 → 助手」中配置模型和 API 密钥。')
    return modelConfig(settings, apiKey)
  }), () => runtimeOptions(settings))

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
    if (!canUseModel(settings, apiKey)) throw new HTTPException(409, { message: '请先在「设置 → 助手」中配置供应商和模型。' })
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
  app.route('/api/assistant', createProviderRoutes(() => ({ settings, apiKey }), !!testModel))
  app.post('/api/assistant', bodyLimit({ maxSize: 16_384 }), async context => {
    const candidate = resolveProviderSettings(await context.req.json().catch(() => null), { settings, apiKey })
    if ('error' in candidate) return context.json(candidate, 400)
    settings = candidate.settings
    apiKey = candidate.apiKey
    return context.json(config())
  })
  app.use('/api/chat', bodyLimit({ maxSize: 2_097_152 }), async (context, next) => {
    if (!canUseModel(settings, apiKey)) return context.json({ error: '请先在「设置 → 助手」中配置模型和 API 密钥。' }, 409)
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
