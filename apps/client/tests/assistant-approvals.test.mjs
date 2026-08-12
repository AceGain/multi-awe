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
