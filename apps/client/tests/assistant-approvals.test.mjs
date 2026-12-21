import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const clientRoot = fileURLToPath(new URL('../', import.meta.url))
const sourceRoot = fileURLToPath(new URL('../src', import.meta.url))
const profile = { id: 'instance-b', name: 'B', app: 'chatgpt', source: 'managed', proxy: { mode: 'direct', url: '' } }
const start = { action: 'startInstance', target: 'B' }
const requests = []
let tavilySecret = null
let fullExportError = null
let server, manager, prepare, submit
let conversation

async function invoke(command, { request, secret, legacySnapshot, snapshot, revision } = {}) {
  if (command === 'assistant_profiles_list') return { profiles: [], activeProfileId: null }
  if (command === 'assistant_conversation_load') {
    if (conversation.snapshot === null && legacySnapshot) conversation = { snapshot: legacySnapshot, revision: 1 }
    return { ...conversation }
  }
  if (command === 'assistant_conversation_save') {
    assert.equal(revision, conversation.revision)
    conversation = { snapshot, revision: revision + 1 }
    return conversation.revision
  }
  if (command === 'assistant_tavily_key') {
    if (secret !== undefined) tavilySecret = secret || null
    return { key: tavilySecret, configured: !!tavilySecret }
  }
  if (command === 'assistant_endpoint') return { url: 'http://127.0.0.1:11223', token: 'test-only' }
  assert.equal(command, 'engine_request')
  requests.push(request)
  if (request.action === 'snapshot') return { configRevision: manager.config.revision, profiles: [] }
  if (request.action === 'logs') return []
  if (request.action === 'defaultExportPath') {
    const target = manager.config.profiles.find(item => item.id === request.id)
    return target ? `C:/fixture/Downloads/${target.name}.mawemig` : null
  }
  if (request.action === 'exportInstance') {
    if (request.scope === 'instance' && fullExportError) throw fullExportError
    return { message: '已加密导出。', path: request.path }
  }
  if (request.action === 'importInstance') {
    const imported = { app: request.app, id: crypto.randomUUID(), source: 'managed', name: request.name,
      note: request.note ?? '', color: request.color ?? '#be185d', root: request.root, proxy: request.proxy, createdAt: '2026-01-01' }
    return { config: { ...manager.config, profiles: [...manager.config.profiles, imported] }, profile: imported }
  }
  if (request.action === 'stop') return { message: '实例已停止。', messageKey: 'native.instanceStopped' }
  if (request.action === 'shortcut' && !request.replace) throw { code: 'SHORTCUT_EXISTS', message: '快捷方式已存在。' }
  return { message: '完成' }
}

beforeEach(async () => {
  globalThis.isTauri = true
  server = await createServer({
    root: clientRoot, configFile: false, appType: 'custom',
    server: { middlewareMode: true, watch: null, hmr: false },
    resolve: { alias: { '@': sourceRoot } },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { noExternal: ['@multi-awe/shared'] },
  })
  const actions = await server.ssrLoadModule('/src/services/assistant-actions.ts')
  prepare = actions.prepareAssistantAction
  submit = actions.submitAssistantAction
  const { getManagerStore } = await server.ssrLoadModule('/src/stores/manager.ts')

  manager = getManagerStore()
  globalThis.window = { __TAURI_INTERNALS__: { invoke } }
  manager.config = { revision: 1, profiles: [profile] }
  requests.length = 0
  tavilySecret = null
  fullExportError = null
  conversation = { snapshot: null, revision: 0 }
})

afterEach(async () => {
  delete globalThis.isTauri
  delete globalThis.window
  await server?.close()
})

test('a manual lifecycle action waits for confirmation before the first desktop command', async () => {
  const card = await prepare(start)
  assert.equal(card.kind, 'form')
  assert.deepEqual(requests, [])
  assert.equal((await submit(card, {})).output.status, 'pending')
  assert.equal(requests[0].action, 'start')
})

test('a Mastra-authorized desktop action executes with no additional approval', async () => {
  const result = await prepare(start, true)
  assert.equal(result.output.status, 'pending')
  assert.equal(requests.filter(request => request.action === 'start').length, 1)
})

test('authorized calls still collect missing targets and private form inputs', async () => {
  const chooser = await prepare({ action: 'startInstance' }, true)
  assert.equal(chooser.kind, 'form')
  assert.equal((await submit(chooser, { selectedId: profile.id }, true)).output.status, 'pending')
  const card = await prepare({ action: 'exportInstance', target: 'B' }, true)
  assert.equal(card.kind, 'form')
  assert.deepEqual(card.fields.find(field => field.name === 'scope').options.map(option => option.value), ['login', 'instance'])
  const result = await submit(card, {
    scope: 'login', path: 'private/export', password: 'secret-password',
  }, true, async (operation, confirmed) => {
    assert.equal(confirmed, true)
    assert.deepEqual(operation, { action: 'exportInstance', target: { id: profile.id, name: profile.name },
      parameters: { path: 'private/export', scope: 'login', passwordProvided: true } })
    assert.ok(!requests.some(request => request.action === 'exportInstance'))
    return { decision: 'allow', expiresAt: Date.now() + 1000, approval: { approved: true, reason: '已确认导出', audit: {
      source: 'reviewer', requestId: 'request-export', decidedAt: Date.now(), operation,
    } } }
  })
  assert.equal(result.output.status, 'ok')
  assert.equal(result.output.approval.audit.operation.parameters.path, 'private/export')
  assert.equal(requests.find(request => request.action === 'exportInstance').password, 'secret-password')
  assert.ok(!JSON.stringify(result.output).includes('secret-password'))
})

test('assistant exports suggest the instance name in Downloads unless a path was specified', async () => {
  const action = { action: 'exportInstance', target: profile.id }
  const suggested = await prepare(action)
  assert.equal(suggested.values.path, 'C:/fixture/Downloads/B.mawemig')
  const path = 'D:/backup/other.mawemig'
  const custom = await prepare({ ...action, values: { path } })
  assert.equal(custom.values.path, path)
  assert.deepEqual(requests, [{ action: 'defaultExportPath', id: profile.id }])
})

test('a second approval prompt never retains migration passwords', async () => {
  const form = await prepare({ action: 'exportInstance', target: 'B' }, true)
  const path = 'private/export'
  const values = { scope: 'login', path, password: 'secret-password' }
  const approval = async () => ({ decision: 'confirm', reason: 'confirm again' })
  const retry = await submit(form, values, true, approval)
  assert.equal(retry.kind, 'form')
  assert.deepEqual(retry.values, { scope: 'login', path })
  assert.ok(!JSON.stringify(retry).includes(values.password))
  await assert.rejects(submit(form, { ...values, password: '123456' }, true, approval), /15/)
  assert.ok(!requests.some(request => request.action === 'exportInstance'))
})

test('ChatGPT-specific tools reject other desktop applications', async () => {
  for (const app of ['antigravity', 'claude']) {
    manager.config.profiles.push({ ...profile, id: app, name: app, app })
    for (const action of ['listCodexChats', 'openCodexChat', 'newCodexChat']) {
      const result = await prepare({ action, target: app }, true)
      assert.equal(result.output.status, 'error')
    }
  }
  assert.deepEqual(requests, [])
})

test('the assistant can export and import Antigravity and Claude credentials and instance data', async () => {
  manager.config = { version: 1, revision: 1, profiles: [], settings: {
    defaultRoot: 'C:/profiles', defaultProxy: { mode: 'direct', url: '' }, closeBehavior: 'tray', theme: 'auto', locale: 'zh-CN',
  } }
  for (const app of ['antigravity', 'claude']) {
    const path = `C:/fixtures/${app}.mawemig`
    const password = 'migration-fixture'
    const imported = await prepare({ action: 'importInstance', values: { app, path, launchAfter: false } }, true)
    assert.equal(imported.kind, 'form')
    assert.equal(imported.values.app, app)
    const importResult = await submit(imported, { password }, true)
    assert.equal(importResult.output.status, 'ok')
    const requested = requests.findLast(request => request.action === 'importInstance')
    assert.equal(requested.app, app)
    assert.equal(requested.scope, 'package')

    const id = importResult.output.data.instanceId
    const exported = await prepare({ action: 'exportInstance', target: id }, true)
    assert.equal(exported.kind, 'form')
    assert.deepEqual(exported.fields.find(field => field.name === 'scope').options.map(option => option.value), ['login', 'instance'])
    const exportResult = await submit(exported, { path, password }, true)
    assert.equal(exportResult.output.status, 'ok')
    assert.deepEqual(requests.findLast(request => request.action === 'exportInstance'),
      { action: 'exportInstance', id, path, password, scope: 'login' })
    await submit(exported, { scope: 'instance', path, password }, true)
    assert.equal(requests.findLast(request => request.action === 'exportInstance').scope, 'instance')
    const loginOnly = await prepare({ action: 'importInstance', values: { app, scope: 'login', path, name: `${app} login`, launchAfter: false } }, true)
    await submit(loginOnly, { password }, true)
    assert.equal(requests.findLast(request => request.action === 'importInstance').scope, 'login')
  }
})

test('a failed full export keeps its cause and never retries with a different scope', async () => {
  const claude = { ...profile, id: 'instance-claude', name: 'Claude Test', app: 'claude' }
  manager.config.profiles.push(claude)
  fullExportError = { code: 'DESKTOP_FULL_CREDENTIALS_UNAVAILABLE', message: '无法迁移凭证：凭证数据未找到。' }
  const password = 'migration-fixture'
  const path = 'C:/fixtures/claude.mawemig'
  const approvedScopes = []
  async function authorize(operation, confirmed) {
    assert.equal(confirmed, true)
    assert.equal(operation.target.id, claude.id)
    assert.equal(operation.parameters.path, path)
    assert.doesNotMatch(JSON.stringify(operation), /migration-fixture/)
    approvedScopes.push(operation.parameters.scope)
    return { decision: 'allow', expiresAt: Date.now() + 1000, approval: { approved: true, reason: '已确认导出', audit: {
      source: 'reviewer', requestId: 'request-export', decidedAt: Date.now(), operation,
    } } }
  }

  const unsupported = await prepare({ action: 'exportInstance', target: claude.id, values: { scope: 'data' } }, true)
  assert.equal(unsupported.output.status, 'error')
  assert.deepEqual(requests, [])

  const full = await prepare({ action: 'exportInstance', target: claude.id, values: { scope: 'instance' } }, true)
  const values = { path, password }
  const failed = await submit(full, values, true, authorize)
  assert.equal(failed.output.status, 'error')
  assert.equal(failed.details, fullExportError.message)
  assert.equal(failed.output.approval.audit.operation.parameters.scope, 'instance')
  assert.deepEqual(approvedScopes, ['instance'])
  assert.deepEqual(requests.filter(request => request.action === 'exportInstance').map(request => request.scope), ['instance'])

  const credentialsOnly = await prepare({ action: 'exportInstance', target: claude.id, values: { scope: 'login' } }, true)
  const exported = await submit(credentialsOnly, values, true, authorize)
  assert.equal(exported.output.status, 'ok')
  assert.equal(exported.output.data.scope, 'login')
  assert.equal(exported.details, `已加密导出。\n${path}`)
  assert.deepEqual(approvedScopes, ['instance', 'login'])
  assert.deepEqual(requests.filter(request => request.action === 'exportInstance').map(request => request.scope), ['instance', 'login'])
  assert.doesNotMatch(JSON.stringify([failed.output, exported.output]), /migration-fixture/)
})

test('desktop execution stops when the approved configuration, authorization or target is stale', async () => {
  for (const problem of ['configuration', 'expired', 'target']) {
    const before = requests.length
    const cancelled = await prepare(start, true, async (operation, confirmed) => {
      assert.equal(confirmed, false)
      assert.deepEqual(operation.target, { id: profile.id, name: profile.name })
      if (problem === 'configuration') manager.config = { ...manager.config, revision: manager.config.revision + 1 }
      const approvedOperation = problem === 'target' ? { ...operation, target: { ...operation.target, id: 'instance-other' } } : operation
      return { decision: 'allow', expiresAt: Date.now() + (problem === 'expired' ? -1 : 1000), approval: { approved: true, reason: '目标一致',
        audit: { source: 'reviewer', requestId: 'request-start', decidedAt: Date.now(), operation: approvedOperation } } }
    })
    assert.equal(cancelled.output.status, 'cancelled')
    assert.equal(requests.length, before)
  }
})

test('overwriting requires a tool call whose arguments include replacement', async () => {
  const input = { action: 'createShortcut', target: 'B', values: { name: 'B' } }
  assert.equal((await prepare(input, true)).output.status, 'error')
  assert.equal((await prepare({ ...input, values: { ...input.values, replace: true } }, true)).output.status, 'ok')
  assert.deepEqual(requests.filter(request => request.action === 'shortcut').map(request => request.replace), [false, true])
})

async function freshAssistant(t) {
  const { createAssistantStore } = await server.ssrLoadModule('/src/stores/assistant.ts')
  const store = createAssistantStore()
  t.after(store.dispose)
  return store
}

function mockConversationStorage(t) {
  const saved = new Map()
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  } })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior)
    else delete globalThis.localStorage
  })
}

test('retired sampling actions keep their saved result cards and cannot run again', async t => {
  mockConversationStorage(t)
  const { newConversation } = await server.ssrLoadModule('/src/services/assistant-conversation.ts')
  const actions = ['enableIoSampling', 'retryIoSampling']
  const output = { status: 'ok', message: '磁盘和网络采样已就绪。', data: { state: 'ready' } }
  const parts = actions.map(action => ({
    type: 'tool', toolCallId: action, output,
    local: { input: { action: 'agentTool', tool: 'multiAwe', args: { action } }, decision: 'confirm' },
  }))
  conversation.snapshot = JSON.stringify({ ...newConversation(), messages: [{ id: 'previous', role: 'assistant', parts }] })

  const assistant = await freshAssistant(t)
  await assistant.loadConversation()
  assert.equal(assistant.hasPendingAction, false)
  for (const action of actions) {
    assert.deepEqual(assistant.cards[action].plan, { kind: 'result', output })
    assert.equal((await prepare({ action }, true)).output.status, 'error')
  }
  assert.deepEqual(requests, [])
})

test('migrated history is available before startup, and a queued send can be canceled or submitted once', async t => {
  mockConversationStorage(t)
  const { newConversation, saveConversation } = await server.ssrLoadModule('/src/services/assistant-conversation.ts')
  const history = [{ id: 'previous', role: 'user', parts: [{ type: 'text', text: '之前的消息' }] }]
  saveConversation({ ...newConversation(), messages: history, draft: '刚发送的消息' })
  const savedProfile = { id: crypto.randomUUID(), provider: 'openai', model: 'gpt-4o', name: '已保存的供应商' }

  const localService = Promise.withResolvers()
  const savedTurn = Promise.withResolvers()
  t.mock.method(window.__TAURI_INTERNALS__, 'invoke', async (command, args) => {
    if (command === 'assistant_endpoint') return localService.promise
    if (command === 'assistant_profiles_list') return { profiles: [savedProfile], activeProfileId: savedProfile.id }
    if (command === 'assistant_secret_get') {
      assert.equal(args.id, savedProfile.id)
      return 'local-fixture-key'
    }
    const result = await invoke(command, args)
    if (command === 'assistant_conversation_save' && JSON.parse(args.snapshot).pending?.input.type === 'message') {
      savedTurn.resolve()
    }
    return result
  })

  const calls = []
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    assert.equal(address.origin, 'http://127.0.0.1:11223')
    const request = `${init.method ?? 'GET'} ${address.pathname}`
    calls.push(request)
    if (request === 'GET /api/assistant') return Response.json({ model: '', configured: false })
    if (request === 'POST /api/assistant/tavily') return Response.json({ configured: false })
    if (request === 'POST /api/assistant') {
      const profile = JSON.parse(init.body)
      assert.equal(profile.profileId, savedProfile.id)
      assert.equal(profile.model, savedProfile.model)
      assert.equal(profile.apiKey, 'local-fixture-key')
      return Response.json({ provider: savedProfile.provider, modelId: savedProfile.model,
        model: 'openai/gpt-4o', profileId: savedProfile.id, configured: true })
    }
    assert.equal(request, 'POST /api/assistant/turn')
    assert.equal(JSON.parse(init.body).input.text, '刚发送的消息')
    return new Response('{"type":"text","text":"收到"}\n{"type":"done"}\n')
  })

  const assistant = await freshAssistant(t)
  const connecting = assistant.connect()
  await Promise.all([assistant.loadConversation(), assistant.loadProfiles()])
  assert.deepEqual(assistant.messages, history)
  assert.equal(assistant.draft, '刚发送的消息')
  assert.equal(assistant.activeModelId, 'gpt-4o')
  assert.equal(assistant.canSend, true)
  assert.deepEqual(calls, [])

  const cancelled = assistant.send()
  await savedTurn.promise
  assert.equal(JSON.parse(conversation.snapshot).pending.input.text, '刚发送的消息')
  assert.equal(assistant.waitingForRuntime, true)
  assert.deepEqual(calls, [])
  await assistant.stop()
  assert.deepEqual(assistant.messages, history)
  assert.equal(assistant.draft, '刚发送的消息')
  assert.equal(assistant.pending, undefined)
  assert.equal(JSON.parse(conversation.snapshot).pending, undefined)
  assert.deepEqual(calls, [])

  const sending = assistant.send()
  localService.resolve({ url: 'http://127.0.0.1:11223', token: 'test-only' })
  await Promise.all([connecting, cancelled, sending])
  assert.deepEqual(calls, ['GET /api/assistant', 'POST /api/assistant/tavily', 'POST /api/assistant', 'POST /api/assistant/turn'])
  const [sent, reply] = assistant.messages.slice(-2)
  assert.ok(Number.isSafeInteger(sent.createdAt))
  assert.equal(sent.endedAt, undefined)
  assert.ok(Number.isSafeInteger(reply.createdAt))
  assert.ok(Number.isSafeInteger(reply.endedAt))
  assert.deepEqual(reply.parts, [{ type: 'text', text: '收到' }])

  localStorage.removeItem('multi-awe.assistant.session.v2')

  const reopened = await freshAssistant(t)
  await reopened.loadConversation()
  assert.deepEqual(reopened.messages, assistant.messages)
})

test('a saved provider restore failure can be retried without re-entering the configuration', async t => {
  mockConversationStorage(t)
  const savedProfile = { id: crypto.randomUUID(), provider: 'openai', model: 'gpt-4o', name: '已保存的供应商' }
  let credentialAvailable = false
  t.mock.method(window.__TAURI_INTERNALS__, 'invoke', async (command, args) => {
    if (command === 'assistant_profiles_list') return { profiles: [savedProfile], activeProfileId: savedProfile.id }
    if (command === 'assistant_secret_get') {
      assert.equal(args.id, savedProfile.id)
      if (!credentialAvailable) throw new Error('无法读取已保存的密钥。')
      return 'local-fixture-key'
    }
    return invoke(command, args)
  })
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    if (address.pathname === '/api/assistant/tavily') return Response.json({ configured: false })
    assert.equal(address.pathname, '/api/assistant')
    if (init.method !== 'POST') return Response.json({ model: '', configured: false })
    assert.equal(JSON.parse(init.body).profileId, savedProfile.id)
    return Response.json({ model: 'openai/gpt-4o', profileId: savedProfile.id, configured: true })
  })

  const assistant = await freshAssistant(t)
  await assistant.connect()
  assert.equal(assistant.providerRestoreError, '无法读取已保存的密钥。')
  assert.equal(assistant.connectionError, '')
  assert.equal(assistant.savedProfile.id, savedProfile.id)

  credentialAvailable = true
  await assistant.connect(true)
  assert.equal(assistant.providerRestoreError, '')
  assert.equal(assistant.model.profileId, savedProfile.id)
  assert.equal(assistant.model.configured, true)
})

async function conversationFixture(t, input, requiresConfirmation, resolveLocal, turnParts = event => [event], settings = {}, resolveDesktop = assert.fail) {
  mockConversationStorage(t)
  const calls = []
  const localCalls = []
  const aborts = []
  const toolCallId = 'one-local-operation'
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    if (address.pathname === '/api/assistant') {
      return Response.json({ model: 'test/fixture', modelId: 'fixture', configured: true, provider: 'test', ...settings })
    }
    const body = JSON.parse(init.body)
    if (address.pathname === '/api/assistant/tavily') return Response.json({ configured: !!body.apiKey })
    if (address.pathname === '/api/assistant/turn/abort') {
      aborts.push(body)
      return Response.json({ ok: true })
    }
    if (address.pathname === '/api/assistant/turn/local') {
      localCalls.push(body)
      return resolveLocal(body, localCalls.length)
    }
    if (address.pathname === '/api/assistant/turn/desktop') return resolveDesktop(body)
    assert.equal(address.pathname, '/api/assistant/turn')
    calls.push(body)
    const event = body.input.type === 'message'
      ? { type: 'tool', toolCallId, input, requiresConfirmation }
      : { type: 'text', text: '已收到本机操作结果。' }
    return new Response([...turnParts(event), { type: 'done' }].map(item => JSON.stringify(item)).join('\n'))
  })
  async function open() {
    const store = await freshAssistant(t)
    await store.connect()
    return store
  }
  return { open, calls, localCalls, aborts, toolCallId }
}

test('the desktop card confirms the resolved instance once and preserves the approval with the result', async t => {
  const approvals = []
  const fixture = await conversationFixture(t, { action: 'stopInstance', target: 'B' }, undefined, assert.fail,
    event => [event.type === 'tool' ? { ...event, requiresApproval: true } : event], {}, ({ operation, confirmed, toolCallId }) => {
      approvals.push({ operation, confirmed, toolCallId })
      if (!confirmed) return Response.json({ decision: 'confirm', reason: '进行中的任务可能中断。' })
      return Response.json({ decision: 'allow', expiresAt: Date.now() + 10_000,
        approval: { approved: true, reason: '用户确认停止 B。', audit: { source: 'reviewer', requestId: 'request-stop',
          decidedAt: Date.now(), confirmedAt: Date.now(), operation } } })
    })
  const store = await fixture.open()
  store.selectPermission('auto')
  store.draft = '停止 B'
  await store.send()
  const { toolCallId } = fixture
  const operation = { action: 'stopInstance', target: { id: profile.id, name: profile.name }, parameters: {} }
  assert.deepEqual(approvals, [{ operation, confirmed: false, toolCallId }])
  assert.deepEqual(requests, [])
  assert.match(store.cards[toolCallId].plan.description, /可能中断/)
  await Promise.all([store.submit(toolCallId, {}), store.submit(toolCallId, {})])
  assert.deepEqual(approvals.at(-1), { operation, confirmed: true, toolCallId })
  assert.equal(approvals.length, 2)
  assert.equal(requests.filter(request => request.action === 'stop').length, 1)
  assert.deepEqual(store.cards[toolCallId].plan.output.approval.audit.operation, operation)
  const restored = await fixture.open()
  assert.deepEqual(restored.cards[toolCallId].plan.output.approval.audit.operation, operation)
})

test('a failed local save leaves the message editable and never submits it to the model', async t => {
  const fixture = await conversationFixture(t, undefined, false, assert.fail)
  const store = await fixture.open()
  let canSave = false
  t.mock.method(window.__TAURI_INTERNALS__, 'invoke', (command, args) => {
    if (command === 'assistant_conversation_save' && !canSave) throw new Error('无法保存本机对话。')
    return invoke(command, args)
  })
  store.draft = '需要保留的草稿'
  await store.send()
  assert.equal(store.error.message, '无法保存本机对话。')
  assert.equal(store.pending.input.text, '需要保留的草稿')
  assert.deepEqual(fixture.calls, [])

  canSave = true
  await store.editFailedMessage()
  assert.equal(store.draft, '需要保留的草稿')
  assert.equal(store.pending, undefined)
  assert.equal(JSON.parse(conversation.snapshot).draft, '需要保留的草稿')
  assert.deepEqual(fixture.calls, [])
})

test('public summaries retain their position through tool continuation and reload without entering model history', async t => {
  const startedAt = Date.UTC(2026, 10, 25, 1, 42)
  let now = startedAt
  t.mock.method(Date, 'now', () => now)
  const summary = (id, text) => ({ type: 'reasoning-summary', id, text })
  const thinking = (id, text) => ({ ...summary(id, text), kind: 'thinking' })
  const text = text => ({ type: 'text', text })
  const fixture = await conversationFixture(t, { action: 'readFile', path: 'sample.txt' }, true,
    () => Response.json({ status: 'ok', message: '读取完成' }), event => event.type === 'tool'
      ? [thinking('first', '确认'), text('正在读取。'), summary('second', '等待'), thinking('first', '文件路径。'), summary('second', '确认。'), event]
      : [summary('after', '已核对结果。'), event])
  const store = await fixture.open()
  store.draft = '读取 sample.txt'
  await store.send()
  assert.equal(store.messages.at(-1).endedAt, null)
  const before = store.messages.at(-1).parts
  assert.deepEqual(before.slice(0, -1), [thinking('first', '确认文件路径。'), text('正在读取。'), summary('second', '等待确认。')])
  assert.equal(before.at(-1).toolCallId, fixture.toolCallId)
  now += 132_000
  const resumed = await fixture.open()
  await resumed.submit(fixture.toolCallId, {})
  const final = resumed.messages.at(-1)
  assert.deepEqual(final.parts, [summary('after', '已核对结果。'), text('已收到本机操作结果。')])
  assert.equal(final.createdAt, startedAt)
  assert.equal(final.endedAt, now)
  const replayed = JSON.stringify(fixture.calls[1].history)
  assert.match(replayed, /正在读取/)
  assert.doesNotMatch(replayed, /确认文件路径|等待确认|reasoning-summary/)
  assert.deepEqual((await fixture.open()).messages, resumed.messages)
})

test('retrying an interrupted reply retains its original start and records its final end', async t => {
  const startedAt = Date.UTC(2026, 10, 25, 1, 42)
  let now = startedAt
  t.mock.method(Date, 'now', () => now)
  const fixture = await conversationFixture(t, undefined, false, assert.fail, () => now === startedAt
    ? [{ type: 'text', text: '部分回复' }, { type: 'error', message: '生成中断' }]
    : [{ type: 'text', text: '完整回复' }])
  const store = await fixture.open()
  store.draft = '继续'
  await store.send()
  assert.equal(store.messages.at(-1).endedAt, null)
  const resumed = await fixture.open()
  now += 132_000
  await resumed.retry()
  const reply = resumed.messages.at(-1)
  assert.equal(resumed.messages.length, 2)
  assert.equal(reply.createdAt, startedAt)
  assert.equal(reply.endedAt, now)
  assert.equal(reply.parts[0].text, '完整回复')
})

test('Agnes Chat exposes a per-conversation thinking switch and restores it only for compatible settings', async t => {
  const settings = { modelId: 'agnes-3.0-flash', api: 'chat', provider: 'custom', baseUrl: 'https://proxy.example/v1', reasoningEffort: 'high' }
  const fixture = await conversationFixture(t, undefined, false, undefined, () => [{ type: 'text', text: '完成' }], settings)
  const store = await fixture.open()
  assert.equal(store.reasoningMode, 'toggle')
  assert.deepEqual(store.effortOptions.map(item => item.id), ['default', 'enabled'])
  store.selectEffort('high')
  assert.equal(store.activeEffort, 'default')
  store.selectEffort('enabled')
  store.draft = '测试'
  await store.send()
  assert.equal(fixture.calls[0].reasoningEffort, 'enabled')
  const restored = await fixture.open()
  assert.equal(restored.activeEffort, 'enabled')
  restored.selectModel('other')
  assert.equal(restored.reasoningMode, 'none')
  assert.equal(restored.activeEffort, 'default')
  restored.selectModel(settings.modelId)
  assert.equal(restored.activeEffort, 'default')
  restored.model = { ...restored.model, api: 'responses' }
  assert.equal(restored.reasoningMode, 'none')
  restored.selectModel('gpt-5')
  assert.deepEqual(restored.effortOptions.map(item => item.id), ['default', 'low', 'medium', 'high'])
  restored.selectEffort('high')
  restored.selectEffort('enabled')
  assert.equal(restored.activeEffort, 'high')
})

test('choosing full access sends the clock query and continues the conversation without a confirmation card', async t => {
  const clock = { action: 'runCommand', shell: 'cmd', command: 'time /t' }
  const fixture = await conversationFixture(t, clock, false, assert.fail, () => [
    { type: 'local-result', toolCallId: fixture.toolCallId, input: clock, output: { status: 'ok', message: '命令退出码 0', data: '12:34' } },
    { type: 'text', text: '12:34' },
  ])
  const store = await fixture.open()
  assert.equal(store.permission, 'manual')
  store.selectPermission('full')
  store.draft = '现在几点'
  await store.send()
  assert.deepEqual(fixture.calls.map(call => [call.input.type, call.permission]), [['message', 'full']])
  assert.deepEqual(fixture.localCalls, [])
  assert.equal(store.cards[fixture.toolCallId].plan.output.data, '12:34')
  assert.equal((await fixture.open()).cards[fixture.toolCallId].plan.output.data, '12:34')
  assert.equal(store.hasPendingAction, false)
})

test('native workspace cards preserve resolved paths and structured arguments across reload', async t => {
  const input = { action: 'workspaceTool', tool: 'ast_edit', resolvedPath: 'C:\\MultiAWE\\Agent\\sample.ts',
    args: { path: 'sample.ts', transform: 'add-import', importSpec: { module: 'node:path', names: ['join'] } } }
  const fixture = await conversationFixture(t, input, true, () => Response.json({ status: 'cancelled', message: '已取消' }))
  const store = await fixture.open()
  store.draft = '添加导入'
  await store.send()
  const restored = await fixture.open()
  assert.deepEqual(restored.cards[fixture.toolCallId].local.input, input)
  const { operationTitle, operationTarget } = await server.ssrLoadModule('/src/components/assistant/workspace-operation.ts')
  assert.equal(operationTitle(input), '编辑代码结构')
  assert.equal(operationTarget(input), 'sample.ts')
  assert.equal(operationTitle({ action: 'workspaceTool', tool: 'delete', args: { recursive: true } }), '递归删除目录及内容')
  assert.equal(operationTarget({ action: 'workspaceTool', tool: 'kill_process', args: { pid: '123' } }), 'PID 123')
})

test('a local proposal requiring confirmation survives reload and sends only the explicit decision', async t => {
  const input = { action: 'writeFile', path: 'sample.txt', content: 'example text' }
  const fixture = await conversationFixture(t, input, true, () => Response.json({ status: 'cancelled', message: '用户已拒绝。' }))
  const first = await fixture.open()
  first.selectPermission('full')
  first.draft = '起草一份说明'
  await first.send()
  assert.equal(fixture.calls[0].permission, 'full')
  assert.deepEqual(fixture.localCalls, [])
  assert.deepEqual(first.cards[fixture.toolCallId].local.input, input)
  const restored = await fixture.open()
  assert.equal(restored.hasPendingAction, true)
  assert.deepEqual(fixture.localCalls, [])
  restored.cancel(fixture.toolCallId)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(fixture.localCalls.map(call => call.decision), ['decline'])
  assert.equal(fixture.calls.at(-1).input.output.status, 'cancelled')
})

test('a manual read waits for explicit confirmation and preserves the returned file contents', async t => {
  const input = { action: 'readFile', path: 'sample.txt' }
  const output = { status: 'ok', message: '已读取。', data: { content: 'sample contents' } }
  const fixture = await conversationFixture(t, input, false, () => Response.json(output))
  const store = await fixture.open()
  store.draft = '读取 sample.txt'
  await store.send()
  assert.equal(fixture.calls[0].permission, 'manual')
  assert.deepEqual(fixture.localCalls, [])
  await Promise.all([store.submit(fixture.toolCallId, {}), store.submit(fixture.toolCallId, {})])
  assert.deepEqual(fixture.localCalls.map(call => call.decision), ['confirm'])
  assert.deepEqual(fixture.calls[1].input.output, output)
  const restored = await fixture.open()
  assert.deepEqual(restored.cards[fixture.toolCallId].plan.output, output)
  assert.equal(fixture.localCalls.length, 1)
})

test('an AI referral retains its reason across reload and accepts the human decision', async t => {
  const input = { action: 'agentTool', tool: 'web_search', args: { query: 'Mastra' } }
  const fixture = await conversationFixture(t, input, true, () => Response.json({ status: 'pending', message: '已批准' }),
    event => event.type === 'tool' ? [{ ...event, reviewReason: '需要核对搜索范围' }] : [event])
  const store = await fixture.open()
  store.selectPermission('auto')
  store.draft = '查找资料'
  await store.send()
  assert.equal(fixture.localCalls.length, 0)
  const reopened = await fixture.open()
  assert.equal(reopened.cards[fixture.toolCallId].local.reviewReason, '需要核对搜索范围')
  await reopened.submit(fixture.toolCallId, {})
  assert.deepEqual(fixture.localCalls.map(call => call.decision), ['confirm'])
})

test('a question in full access collects multiple answers after reload without an approval request', async t => {
  const question = { question: '选哪些？', selectionMode: 'multi_select', options: [{ label: 'A' }, { label: 'B' }] }
  const fixture = await conversationFixture(t, question, undefined, assert.fail)
  const store = await fixture.open()
  store.selectPermission('full')
  store.draft = '问我'
  await store.send()
  const reopened = await fixture.open()
  assert.deepEqual(reopened.cards[fixture.toolCallId].question, question)
  await reopened.submit(fixture.toolCallId, { answer: ['A', 'B'] })
  assert.deepEqual(fixture.calls.at(-1).input.output.data, ['A', 'B'])
  assert.deepEqual(fixture.localCalls, [])
  assert.equal(reopened.hasPendingAction, false)
})

test('a binary file receipt retains its full Base64 payload for continuation and restored cards', async t => {
  const input = { action: 'readFile', path: 'sample.bin', encoding: 'base64' }
  const bytes = Buffer.from(Array.from({ length: 8192 }, (_, index) => index % 256))
  const output = { status: 'ok', message: '已读取文件。', data: {
    path: input.path, encoding: 'base64', content: bytes.toString('base64'), bytes: bytes.length,
  } }
  const fixture = await conversationFixture(t, input, true, () => Response.json(output))
  const store = await fixture.open()
  store.draft = '读取 sample.bin'
  await store.send()
  assert.deepEqual(store.cards[fixture.toolCallId].local.input, input)
  await store.submit(fixture.toolCallId, {})
  assert.deepEqual(fixture.calls[1].input.output, output)
  const restored = await fixture.open()
  assert.equal(restored.cards[fixture.toolCallId].local.input.encoding, 'base64')
  assert.deepEqual(restored.cards[fixture.toolCallId].plan.output, output)
})

test('a disconnected authorized read is reconciled with a status-only request on the original call ID', async t => {
  const input = { action: 'readFile', path: 'sample.txt' }
  const output = { status: 'ok', message: '已读取。', approval: { approved: true, reason: '与请求一致。' } }
  const fixture = await conversationFixture(t, input, false, (_call, count) => {
    if (count === 1) throw new Error('response lost')
    return Response.json(output)
  })
  const store = await fixture.open()
  store.selectPermission('auto')
  store.draft = '读取 sample.txt'
  await store.send()
  await store.submit(fixture.toolCallId, {})
  assert.equal(fixture.localCalls.length, 1)
  assert.equal(store.cards[fixture.toolCallId].local.decision, 'confirm')
  const restored = await fixture.open()
  assert.equal(fixture.localCalls.length, 1)
  restored.cancel(fixture.toolCallId)
  assert.equal(fixture.localCalls.length, 1)
  await restored.submit(fixture.toolCallId, {})
  assert.deepEqual(fixture.localCalls[1], { ...fixture.localCalls[0], decision: 'status' })
  assert.deepEqual(fixture.calls[1].input.output, output)
})

test('checking a decision that never reached the service returns the card to manual confirmation', async t => {
  const input = { action: 'readFile', path: 'sample.txt' }
  const fixture = await conversationFixture(t, input, false, (call, count) => {
    if (count === 1) throw new Error('request lost')
    if (call.decision === 'status') return Response.json({ code: 'LOCAL_DECISION_MISSING' }, { status: 409 })
    return Response.json({ status: 'ok', message: '已读取。' })
  })
  const store = await fixture.open()
  store.selectPermission('manual')
  store.draft = '读取 sample.txt'
  await store.send()
  await store.submit(fixture.toolCallId, {})
  await store.submit(fixture.toolCallId, {})
  assert.deepEqual(fixture.localCalls.map(call => call.decision), ['confirm', 'status'])
  assert.equal(store.cards[fixture.toolCallId].local.decision, undefined)
  assert.equal(store.hasPendingAction, true)
  await store.submit(fixture.toolCallId, {})
  assert.equal(fixture.localCalls.at(-1).decision, 'confirm')
})

test('stopping an in-flight local operation retains its final receipt without resuming the agent', async t => {
  const started = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const fixture = await conversationFixture(t, { action: 'readFile', path: 'sample.txt' }, true, () => {
    started.resolve()
    return finished.promise
  })
  const store = await fixture.open()
  store.draft = '读取 sample.txt'
  await store.send()
  const confirming = store.submit(fixture.toolCallId, {})
  await started.promise
  assert.equal(store.canStop, true)
  await store.stop()
  assert.equal(fixture.aborts.length, 1)
  assert.equal(store.messages.at(-1).endedAt, null)
  finished.resolve(Response.json({ status: 'cancelled', message: '已停止。' }))
  await confirming
  assert.equal(store.canStop, false)
  assert.equal(fixture.calls.length, 1)
  assert.equal(store.cards[fixture.toolCallId].plan.output.status, 'cancelled')
  assert.ok(Number.isSafeInteger(store.messages.at(-1).endedAt))
})

test('a stopped tool continuation ends when its outstanding receipt arrives', async t => {
  let now = Date.UTC(2026, 10, 25, 1, 42)
  t.mock.method(Date, 'now', () => now)
  const fixture = await conversationFixture(t, { action: 'readFile', path: 'sample.txt' }, true,
    () => Response.json({ status: 'pending', message: '已批准' }))
  const store = await fixture.open()
  store.draft = '读取 sample.txt'
  await store.send()

  const requested = Promise.withResolvers()
  const receipt = Promise.withResolvers()
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url.pathname !== '/api/assistant/turn') return fetch(url, init)
    requested.resolve()
    return receipt.promise
  })
  const continuing = store.submit(fixture.toolCallId, {})
  await requested.promise
  await store.stop()
  assert.equal(store.messages.at(-1).endedAt, null)

  now += 132_000
  const event = { type: 'local-result', toolCallId: fixture.toolCallId, output: { status: 'cancelled', message: '操作已停止。' } }
  receipt.resolve(new Response(JSON.stringify(event) + '\n{"type":"done"}\n'))
  await continuing
  assert.equal(store.cards[fixture.toolCallId].plan.output.status, 'cancelled')
  assert.equal(store.messages.at(-1).endedAt, now)
  assert.equal((await fixture.open()).messages.at(-1).endedAt, now)
})
