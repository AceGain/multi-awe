import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'

const clientRoot = fileURLToPath(new URL('../', import.meta.url))
const sourceRoot = fileURLToPath(new URL('../src', import.meta.url))
const profile = { id: 'instance-b', name: 'B', source: 'managed', proxy: { mode: 'direct', url: '' } }
const start = { action: 'startInstance', target: 'B' }
const requests = []
const reviews = []
let server, manager, prepare, submit

async function invoke(command, { request }) {
  if (command === 'assistant_endpoint') return { url: 'http://127.0.0.1:11223', token: 'test-only' }
  assert.equal(command, 'engine_request')
  requests.push(request)
  if (request.action === 'snapshot') return { configRevision: manager.config.revision, profiles: [] }
  if (request.action === 'logs') return []
  if (request.action === 'shortcut' && !request.replace) throw { code: 'SHORTCUT_EXISTS', message: '快捷方式已存在。' }
  return { message: '完成' }
}

const automatic = approved => ({
  mode: 'auto',
  async review(request) {
    reviews.push(request)
    return { approved, reason: approved ? '符合用户指令' : '超出用户指令' }
  },
})

before(async () => {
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
  const { useManagerStore } = await server.ssrLoadModule('/src/stores/manager.ts')
  setActivePinia(createPinia())
  manager = useManagerStore()
  globalThis.window = { __TAURI_INTERNALS__: { invoke } }
})

beforeEach(() => {
  manager.config = { revision: 1, profiles: [profile] }
  requests.length = 0
  reviews.length = 0
})

after(async () => {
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

test('automatic approval runs the requested action and retains the decision', async () => {
  const result = await prepare(start, automatic(true))
  assert.equal(result.output.approval.reason, '符合用户指令')
  assert.equal(reviews[0].targetId, profile.id)
  assert.equal(requests[0].action, 'start')
})

test('denial, review failures and invalid decisions never invoke a desktop command', async () => {
  assert.equal((await prepare(start, automatic(false))).output.status, 'cancelled')
  for (const review of [
    async () => { throw new Error('模型连接失败') },
    async () => ({ approved: 'true', reason: '无效决定' }),
    async () => ({ approved: true, reason: '' }),
  ]) {
    assert.equal((await prepare(start, { mode: 'auto', review })).output.status, 'error')
  }
  assert.deepEqual(requests, [])
})

test('full access executes complete actions without a model review', async () => {
  const policy = { mode: 'full', review: assert.fail }
  assert.equal((await prepare(start, policy)).output.status, 'pending')
  assert.equal(requests[0].action, 'start')
})

test('target selection and private form inputs are resolved before review', async () => {
  const policy = automatic(false)
  const chooser = await prepare({ action: 'startInstance' }, policy)
  assert.equal(chooser.kind, 'form')
  assert.equal(reviews.length, 0)
  assert.equal((await submit(chooser, { selectedId: profile.id }, policy)).output.status, 'cancelled')
  assert.equal(reviews[0].targetId, profile.id)
  assert.equal(reviews[0].parameters.targetResolution, 'selected-by-user')
  assert.deepEqual(requests, [])

  const card = await prepare({ action: 'exportInstance', target: 'B' }, automatic(true))
  assert.equal(card.kind, 'form')
  assert.equal(reviews.length, 1)
  const result = await submit(card, {
    scope: 'login', path: 'private/export', password: 'secret-password', confirmPassword: 'secret-password',
  }, automatic(true))
  assert.equal(result.output.status, 'ok')
  assert.deepEqual(reviews[1], {
    action: 'exportInstance', targetId: profile.id, parameters: { scope: 'login', hasPath: true, targetResolution: 'matched-request' },
  })
  assert.equal(requests[0].password, 'secret-password')
  assert.ok(!JSON.stringify(result.output).includes('secret-password'))
})

test('overwriting a shortcut requires a decision on the changed operation', async () => {
  const result = await prepare({ action: 'createShortcut', target: 'B', values: { name: 'B' } }, {
    mode: 'auto',
    async review(request) {
      reviews.push(request)
      return { approved: !request.parameters.replace, reason: '仅允许创建' }
    },
  })
  assert.equal(result.output.status, 'cancelled')
  assert.deepEqual(reviews.map(request => request.parameters.replace), [false, true])
  assert.deepEqual(requests.map(request => request.replace), [false])
})

test('a configuration change invalidates an outstanding model decision', async () => {
  const result = await prepare(start, {
    mode: 'auto',
    async review() {
      manager.config = { ...manager.config, revision: 2 }
      return { approved: true, reason: '允许启动' }
    },
  })
  assert.equal(result.output.status, 'cancelled')
  assert.deepEqual(requests, [])
})

async function conversationFixture(t, input, requiresConfirmation, resolveLocal) {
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
  const calls = []
  const localCalls = []
  const aborts = []
  const toolCallId = 'one-local-operation'
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    if (address.pathname === '/api/assistant') {
      return Response.json({ model: 'test/fixture', modelId: 'fixture', configured: true, provider: 'test' })
    }
    const body = JSON.parse(init.body)
    if (address.pathname === '/api/assistant/turn/abort') {
      aborts.push(body)
      return Response.json({ ok: true })
    }
    if (address.pathname === '/api/assistant/turn/local') {
      localCalls.push(body)
      return resolveLocal(body, localCalls.length)
    }
    assert.equal(address.pathname, '/api/assistant/turn')
    calls.push(body)
    const event = body.input.type === 'message'
      ? { type: 'tool', toolCallId, input, requiresConfirmation }
      : { type: 'text', text: '已收到本机操作结果。' }
    return new Response([event, { type: 'done' }].map(item => JSON.stringify(item)).join('\n'))
  })
  const { useAssistantStore } = await server.ssrLoadModule('/src/stores/assistant.ts')
  async function open() {
    setActivePinia(createPinia())
    const store = useAssistantStore()
    await store.connect()
    return store
  }
  return { open, calls, localCalls, aborts, toolCallId }
}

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
  assert.equal(fixture.localCalls.length, 1)
  assert.equal(store.cards[fixture.toolCallId].local.decision, 'approve')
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
  store.selectPermission('full')
  store.draft = '读取 sample.txt'
  await store.send()
  await store.submit(fixture.toolCallId, {})
  assert.deepEqual(fixture.localCalls.map(call => call.decision), ['approve', 'status'])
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
  finished.resolve(Response.json({ status: 'cancelled', message: '已停止。' }))
  await confirming
  assert.equal(store.canStop, false)
  assert.equal(fixture.calls.length, 1)
  assert.equal(store.cards[fixture.toolCallId].plan.output.status, 'cancelled')
})
