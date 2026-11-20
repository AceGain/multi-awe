import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { chatRoute } from '@mastra/ai-sdk'
import { Mastra } from '@mastra/core'
import { getProviderConfig } from '@mastra/core/llm'
import { MastraServer, type HonoBindings, type HonoVariables } from '@mastra/hono'
import { createAssistant } from './agent.ts'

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
const settingsSchema = z.strictObject({
  model: modelSchema,
  apiKey: z.string().trim().max(8192).optional(),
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

function modelConfig(model: string, apiKey: string) {
  return apiKey ? { id: model as `${string}/${string}`, apiKey } : model
}

interface AssistantAppOptions {
  token: string
  initialModel?: string
  testModel?: Parameters<typeof createAssistant>[0]
}

export async function createAssistantApp({ token, initialModel, testModel }: AssistantAppOptions) {
  if (!token) throw new Error('助手服务需要桌面端的认证凭据。')

  let model = modelSchema.safeParse(initialModel).data ?? ''
  let apiKey = ''
  const canUseModel = (modelName = model, key = apiKey) => {
    const names = credentialNames(modelName)
    return !!modelName && !!names && (!!key || names.length === 0 || names.some((name) => !!process.env[name]))
  }
  const config = () => ({ model, configured: canUseModel() })
  const assistant = createAssistant(testModel ?? (() => {
    if (!canUseModel()) throw new Error('请先在助手页面配置模型和认证。')
    return modelConfig(model, apiKey)
  }))

  async function validateModel(modelName: string, key: string) {
    if (!canUseModel(modelName, key)) throw new Error('请提供有效的模型和 API 密钥。')
    if (testModel) return
    await createAssistant(modelConfig(modelName, key)).generate('Reply with OK.', {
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
        defaultOptions: { maxSteps: 6 },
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
    if (!input.success) return context.json({ error: '请提供有效的模型名称和 API 密钥。' }, 400)
    if (!credentialNames(input.data.model)) return context.json({ error: 'Mastra 未登记此模型提供方。' }, 400)
    const sameProvider = model.split('/')[0] === input.data.model.split('/')[0]
    const nextApiKey = input.data.apiKey ?? (sameProvider ? apiKey : '')
    try {
      await validateModel(input.data.model, nextApiKey)
    } catch (_error) {
      return context.json({ error: '模型验证失败，请检查模型名称、API 密钥和网络。' }, 400)
    }
    model = input.data.model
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
