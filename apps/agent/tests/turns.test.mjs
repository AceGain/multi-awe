import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { assistantActions } from '@multi-awe/shared/assistant'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { createAssistantApp } from '../src/app.ts'
import { createAttachmentStore } from '../src/attachments.ts'
import { parseDesktopToolInput } from '../src/desktop-tools.ts'

const workspaceParent = await mkdtemp(join(tmpdir(), 'multi-awe-turn-workspace-'))
const workspacePath = join(workspaceParent, 'Agent')
const previousWorkspace = process.env.MULTIAWE_ASSISTANT_WORKSPACE
process.env.MULTIAWE_ASSISTANT_WORKSPACE = workspacePath
after(() => {
  if (previousWorkspace === undefined) delete process.env.MULTIAWE_ASSISTANT_WORKSPACE
  else process.env.MULTIAWE_ASSISTANT_WORKSPACE = previousWorkspace
  return rm(workspaceParent, { recursive: true, force: true })
})

const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } }
const workspaceNames = { readFile: 'read_file', writeFile: 'write_file', runCommand: 'execute_command' }
const expectedWorkspaceNames = ['read_file', 'list_files', 'file_stat', 'grep', 'write_file', 'edit_file', 'delete', 'mkdir',
  'ast_edit', 'apply_patch', 'execute_command', 'get_process_output', 'kill_process']
const expectedDesktopActions = {
  multi_awe_query: ['listInstances', 'inspectInstance', 'readLogs', 'refresh', 'checkProxy', 'openFolder'],
  multi_awe_control: ['startInstance', 'focusInstance', 'stopInstance', 'forceStopInstance', 'restartInstance', 'applyAppearance', 'exitManager'],
  multi_awe_config: ['getSettings', 'updateSettings', 'createInstance', 'editInstance', 'reorderInstances', 'removeInstance',
    'createShortcut'],
  multi_awe_migration: ['exportInstance', 'importInstance', 'restoreConfig'],
  multi_awe_codex: ['listCodexChats', 'openCodexChat', 'newCodexChat'],
}
function workspaceCall(toolCallId, { action, shell, ...args }) {
  if (action === 'workspaceTool') return { type: 'tool-call', toolCallId, toolName: args.tool, input: JSON.stringify(args.args) }
  return { type: 'tool-call', toolCallId, toolName: workspaceNames[action], input: JSON.stringify(args) }
}
function reply(text) {
  return [
    { type: 'text-start', id: 'reply' },
    { type: 'text-delta', id: 'reply', delta: text },
    { type: 'text-end', id: 'reply' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage },
  ]
}
function reasoning(id, fragments, providerMetadata) {
  return [
    { type: 'reasoning-start', id, providerMetadata },
    ...fragments.map(delta => ({ type: 'reasoning-delta', id, delta })),
    { type: 'reasoning-end', id, providerMetadata },
  ]
}
async function client(doStream, attachmentRoot, tavilyApiBaseURL) {
  const token = randomUUID()
  const app = await createAssistantApp({ token, attachmentRoot, tavilyApiBaseURL, testModel: new MockLanguageModelV4({
    doStream: async options => ({ stream: simulateReadableStream({ chunks: await doStream(options) }) }),
    doGenerate: async options => {
      const chunks = await doStream(options)
      const content = chunks.filter(chunk => chunk.type === 'reasoning-delta' || chunk.type === 'text-delta')
        .map(chunk => ({ type: chunk.type === 'reasoning-delta' ? 'reasoning' : 'text', text: chunk.delta }))
      return { content, finishReason: { unified: 'stop' }, usage }
    },
  }) })
  const post = (path, body) => app.request('/api/assistant' + path, { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const configured = await post('', { model: 'openai/gpt-5', apiKey: 'test-key', maxRetries: 0 })
  assert.equal(configured.status, 200, await configured.clone().text())
  return post
}
async function events(response) {
  assert.equal(response.status, 200, await response.clone().text())
  return (await response.text()).trim().split('\n').map(line => JSON.parse(line))
}

test('native sessions stream independently and replay a disconnected request once', { timeout: 20_000 }, async () => {
  const prompts = []
  const post = await client(options => { prompts.push(options); return reply('好') })
  const a = { sessionId: randomUUID(), requestId: randomUUID(), modelId: 'gpt-5', reasoningEffort: 'high', input: { type: 'message', text: '第一轮' } }
  const stream = await events(await post('/turn', a))
  assert.deepEqual(stream, [{ type: 'text', text: '好' }, { type: 'done' }])
  assert.deepEqual(await events(await post('/turn', a)), stream)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].providerOptions.openai.reasoningEffort, 'high')
  const b = { ...a, sessionId: randomUUID(), requestId: randomUUID(), reasoningEffort: 'default', input: { type: 'message', text: '独立会话' } }
  await events(await post('/turn', b))
  assert.doesNotMatch(JSON.stringify(prompts[1].prompt), /第一轮/)
  assert.equal(prompts[1].providerOptions?.openai?.reasoningEffort, undefined)
  await events(await post('/turn', { ...a, requestId: randomUUID(), input: { type: 'message', text: '继续' } }))
  assert.match(JSON.stringify(prompts[2].prompt), /第一轮/)
})

test('turns stream distinct public summary spans, omit redactions and replay the original ids', async () => {
  const post = await client(() => [
    // A provider can begin with a delta. Mastra then announces an already populated part.
    { type: 'reasoning-delta', id: 'first', delta: '分' },
    { type: 'reasoning-delta', id: 'first', delta: '析' },
    { type: 'reasoning-end', id: 'first', providerMetadata: { openai: { reasoningEncryptedContent: 'opaque-blob' } } },
    ...reasoning('redacted', ['hidden'], { anthropic: { redactedData: 'redacted-blob' } }),
    ...reasoning('second', ['复核'], { anthropic: { signature: 'opaque-signature' } }),
    ...reply('答复'),
  ])
  const turn = { sessionId: randomUUID(), requestId: randomUUID(), input: { type: 'message', text: '请分析' } }
  const stream = await events(await post('/turn', turn))
  const [first, , second] = stream
  assert.ok(first.id && second.id)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(stream, [
    { type: 'reasoning-summary', id: first.id, text: '分' },
    { type: 'reasoning-summary', id: first.id, text: '析' },
    { type: 'reasoning-summary', id: second.id, text: '复核' },
    { type: 'text', text: '答复' }, { type: 'done' },
  ])
  assert.deepEqual(await events(await post('/turn', turn)), stream)
})

test('turns omit empty summaries and ignore unclassified chat-completions reasoning', async () => {
  let includeUnclassified = false
  const post = await client(() => [
    ...reasoning('empty', [], { openai: { reasoningEncryptedContent: 'opaque-blob' } }),
    ...(includeUnclassified ? reasoning('internal', ['内部文本']) : []),
    ...reply('答复'),
  ])
  const turn = () => post('/turn', { sessionId: randomUUID(), requestId: randomUUID(), input: { type: 'message', text: '请分析' } }).then(events)
  const answer = [{ type: 'text', text: '答复' }, { type: 'done' }]
  assert.deepEqual(await turn(), answer)
  const configured = await post('', { provider: 'fixture', modelId: 'gpt-5', baseUrl: 'http://127.0.0.1:12345/v1', api: 'chat', apiKey: 'test-key' })
  assert.equal(configured.status, 200, await configured.clone().text())
  includeUnclassified = true
  assert.deepEqual(await turn(), answer)
})

test('switching from high effort to Agnes thinking streams labeled blocks and clears the old effort', async () => {
  const prompts = []
  const post = await client(options => {
    prompts.push(options)
    return [...reasoning('block', ['权衡', '方案']), ...reply('答复')]
  })
  const sessionId = randomUUID()
  const turn = reasoningEffort => post('/turn', { sessionId, requestId: randomUUID(), reasoningEffort, input: { type: 'message', text: '请分析' } })
  await events(await turn('high'))
  assert.equal(prompts[0].providerOptions.openai.reasoningEffort, 'high')
  const configured = await post('', { provider: 'agnes', modelId: 'agnes-3.0-flash', api: 'chat',
    baseUrl: 'https://apihub.agnes-ai.com/v1', apiKey: 'test-key' })
  assert.equal(configured.status, 200, await configured.clone().text())
  const stream = await events(await turn('enabled'))
  assert.ok(stream[0].id)
  assert.deepEqual(stream, [
    { type: 'reasoning-summary', id: stream[0].id, kind: 'thinking', text: '权衡' },
    { type: 'reasoning-summary', id: stream[0].id, kind: 'thinking', text: '方案' },
    { type: 'text', text: '答复' }, { type: 'done' },
  ])
  assert.equal(prompts[1].providerOptions?.openai?.reasoningEffort, undefined)
})

test('a desktop restart is reviewed with the confirmed instance ID and resumes exactly once', { timeout: 30_000 }, async () => {
  const sessionId = randomUUID()
  const operation = { action: 'restartInstance', target: { id: 'instance-b', name: 'B' }, parameters: {} }
  let steps = 0
  let reviews = 0
  const post = await client(options => {
    const contents = JSON.stringify(options.prompt)
    if (contents.includes('独立审批者')) {
      reviews += 1
      assert.ok(!options.tools?.length)
      assert.equal(options.providerOptions?.openai?.reasoningSummary, undefined)
      const review = JSON.parse(options.prompt.find(message => message.role === 'user').content[0].text)
      assert.equal(review.userRequest, '请重启 B')
      assert.deepEqual(review.operation, operation)
      assert.equal(review.risk.level, 'high')
      assert.equal(review.authorization.source, 'confirmation')
      assert.equal(review.authorization.toolCallId, 'restart-b')
      assert.equal(review.authorization.remainingUses, 1)
      assert.ok(review.authorization.expiresAt > review.authorization.confirmedAt)
      return [...reasoning('review', ['审批者内部文本']), ...reply('{"decision":"allow","reason":"目标与用户指令一致。"}')]
    }
    if (++steps === 1) return [
      ...reasoning('before', ['确认目标']),
      { type: 'tool-call', toolCallId: 'restart-b', toolName: 'multi_awe_control', input: '{"action":"restartInstance","target":"B"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
    assert.match(contents, /已完成重启/)
    return [...reasoning('after', ['核对结果']), ...reply('B 已重启。')]
  })
  const input = { sessionId, requestId: randomUUID(), permission: 'auto', input: { type: 'message', text: '请重启 B' } }
  const first = await events(await post('/turn', input))
  assert.ok(first[0].id)
  assert.deepEqual(first, [{ type: 'reasoning-summary', id: first[0].id, text: '确认目标' },
    { type: 'tool', toolCallId: 'restart-b', input: { action: 'restartInstance', target: 'B' }, requiresApproval: true }, { type: 'done' }])
  const result = { sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId: 'restart-b', output: { status: 'ok', message: '已完成重启' } } }
  assert.equal((await post('/turn', result)).status, 409)
  const authorize = (confirmed, finalOperation = operation) => post('/turn/desktop', { sessionId, toolCallId: 'restart-b', operation: finalOperation, confirmed })
  assert.equal((await authorize(true, { ...operation, target: undefined })).status, 400)
  assert.equal((await authorize(true, { ...operation, action: 'startInstance' })).status, 400)
  assert.equal((await (await authorize(false)).json()).decision, 'confirm')
  assert.equal(reviews, 0)
  const attempts = await Promise.all([authorize(true), authorize(true)])
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409])
  const receipt = await attempts.find(response => response.ok).json()
  assert.equal(receipt.decision, 'allow')
  assert.equal(receipt.approval.audit.requestId, input.requestId)
  assert.deepEqual(receipt.approval.audit.operation, operation)
  const continued = await events(await post('/turn', result))
  assert.ok(continued[0].id)
  assert.notEqual(first[0].id, continued[0].id)
  assert.deepEqual(continued, [{ type: 'reasoning-summary', id: continued[0].id, text: '核对结果' },
    { type: 'text', text: 'B 已重启。' }, { type: 'done' }])
  assert.deepEqual(await events(await post('/turn', result)), continued)
  assert.deepEqual(await events(await post('/turn', input)), [first[0], { type: 'done' }])
  assert.equal(reviews, 1)
  assert.equal(steps, 2)
  assert.equal((await post('/turn', { ...result, requestId: randomUUID() })).status, 409)
})

test('desktop tools advertise five action groups and resume a validated migration through the existing approval card', { timeout: 20_000 }, async () => {
  let steps = 0
  const sessionId = randomUUID()
  const path = 'C:\\Backups\\B.zip'
  const post = await client(options => {
    if (steps++) {
      assert.match(JSON.stringify(options.prompt), /B 已导出/)
      return reply('导出完成。')
    }
    assert.equal(options.tools.some(tool => tool.name === 'multiAwe'), false)
    const desktop = options.tools.filter(tool => tool.name.startsWith('multi_awe_'))
    assert.deepEqual(Object.fromEntries(desktop.map(tool => [tool.name, tool.inputSchema.properties.action.enum])), expectedDesktopActions)
    for (const { inputSchema } of desktop) {
      assert.equal(inputSchema.type, 'object')
      assert.deepEqual(inputSchema.required, ['action'])
      assert.ok(!('values' in inputSchema.properties) && !('password' in inputSchema.properties))
    }
    const migration = desktop.find(tool => tool.name === 'multi_awe_migration')
    assert.match(migration.inputSchema.properties.action.description, /exportInstance（可选 target、path、scope）/)
    return [
      { type: 'tool-call', toolCallId: 'export-b', toolName: 'multi_awe_migration',
        input: JSON.stringify({ action: 'exportInstance', target: 'B', path, scope: 'instance' }) },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), input }).then(events)
  const operation = { action: 'exportInstance', target: 'B', values: { path, scope: 'instance' } }
  const [approval] = await turn({ type: 'message', text: '导出 B 的登录状态和资料' })
  assert.deepEqual(approval, { type: 'tool', toolCallId: 'export-b', input: operation, requiresApproval: true })
  const authorize = confirmed => post('/turn/desktop', { sessionId, toolCallId: 'export-b', confirmed,
    operation: { action: 'exportInstance', target: { id: 'instance-b', name: 'B' }, parameters: { path, scope: 'instance', passwordProvided: true } } })
  assert.equal((await (await authorize(false)).json()).decision, 'confirm')
  const receipt = await (await authorize(true)).json()
  assert.equal(receipt.decision, 'allow')
  assert.equal(receipt.approval.audit.source, 'user')
  assert.deepEqual(await turn({ type: 'tool-result', toolCallId: 'export-b', output: { status: 'ok', message: 'B 已导出' } }),
    [{ type: 'text', text: '导出完成。' }, { type: 'done' }])
  assert.equal(steps, 2)
})

test('desktop inputs are checked against each action instead of its entire group', () => {
  assert.deepEqual(Object.values(expectedDesktopActions).flat().sort(), [...assistantActions].sort())
  const invalid = [
    ['multi_awe_query', { action: 'restartInstance', target: 'B' }],
    ['multi_awe_query', { action: 'readLogs', folder: 'logs' }],
    ['multi_awe_query', { action: 'openFolder', folder: 'data', target: 'B' }],
    ['multi_awe_control', { action: 'restartInstance', values: { scope: 'instance' } }],
    ['multi_awe_control', { action: 'exitManager', target: 'B' }],
    ['multi_awe_config', { action: 'createInstance', source: 'migration' }],
    ['multi_awe_config', { action: 'createInstance', source: 'default', root: 'C:\\Profiles\\B' }],
    ['multi_awe_config', { action: 'createInstance', source: 'default', color: '#123456' }],
    ['multi_awe_config', { action: 'editInstance', root: 'C:\\Profiles\\B' }],
    ['multi_awe_config', { action: 'enableIoSampling' }],
    ['multi_awe_config', { action: 'retryIoSampling' }],
    ['multi_awe_migration', { action: 'exportInstance', scope: 'package' }],
    ['multi_awe_migration', { action: 'exportInstance', scope: 'data' }],
    ['multi_awe_migration', { action: 'importInstance', scope: 'instance' }],
    ['multi_awe_migration', { action: 'importInstance', scope: 'data' }],
    ['multi_awe_migration', { action: 'importInstance', password: 'fixture' }],
    ['multi_awe_migration', { action: 'importInstance', password: null }],
    ['multi_awe_migration', { action: 'exportInstance', scope: 'package', root: null }],
    ['multi_awe_query', { action: null, target: null }],
    ['multi_awe_config', { action: 'reorderInstances', ids: ['a', null] }],
    ['multi_awe_codex', { action: 'newCodexChat', threadId: 'latest' }],
  ]
  for (const [tool, args] of invalid) assert.equal(parseDesktopToolInput(tool, args), undefined, JSON.stringify(args))
  for (const [tool, actions] of Object.entries(expectedDesktopActions)) {
    for (const action of actions) assert.deepEqual(parseDesktopToolInput(tool, { action }), { action })
  }
  assert.deepEqual(parseDesktopToolInput('multi_awe_config', { action: 'createInstance', source: 'default', launchAfter: false, color: null }),
    { action: 'createInstance', values: { source: 'default', launchAfter: false } })
  for (const app of ['chatgpt', 'antigravity', 'claude']) {
    const values = { app, source: 'default', proxyMode: 'manual', proxyAddress: 'http://127.0.0.1:7890' }
    assert.deepEqual(parseDesktopToolInput('multi_awe_config', { action: 'createInstance', ...values }),
      { action: 'createInstance', values })
  }
  assert.equal(parseDesktopToolInput('multi_awe_config', { action: 'createInstance', app: 'other' }), undefined)
  for (const scope of ['login', 'instance']) {
    assert.deepEqual(parseDesktopToolInput('multi_awe_migration', { action: 'exportInstance', target: 'Claude Test', scope }),
      { action: 'exportInstance', target: 'Claude Test', values: { scope } })
  }
  assert.deepEqual(parseDesktopToolInput('multi_awe_migration', { action: 'importInstance', scope: 'package', note: '', target: null }),
    { action: 'importInstance', values: { scope: 'package', note: '' } })
  for (const app of ['antigravity', 'claude']) {
    assert.deepEqual(parseDesktopToolInput('multi_awe_migration', { action: 'importInstance', app, scope: 'package' }),
      { action: 'importInstance', values: { app, scope: 'package' } })
    assert.deepEqual(parseDesktopToolInput('multi_awe_migration', { action: 'importInstance', app, scope: 'login' }),
      { action: 'importInstance', values: { app, scope: 'login' } })
  }
})

test('a bad action-specific argument reaches the model without review or a desktop operation card', { timeout: 20_000 }, async () => {
  for (const permission of ['manual', 'auto', 'full']) {
    let steps = 0
    const post = await client(({ prompt }) => {
      assert.doesNotMatch(JSON.stringify(prompt), /独立审批者/)
      if (steps++) {
        assert.match(JSON.stringify(prompt), /bad-scope/)
        return reply('需要修正导出范围。')
      }
      return [
        { type: 'tool-call', toolCallId: 'bad-scope', toolName: 'multi_awe_migration', input: '{"action":"exportInstance","scope":"package"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
      ]
    })
    const stream = await events(await post('/turn', { sessionId: randomUUID(), requestId: randomUUID(), permission,
      input: { type: 'message', text: '导出实例' } }))
    assert.deepEqual(stream, [{ type: 'text', text: '需要修正导出范围。' }, { type: 'done' }])
    assert.equal(steps, 2)
  }
})

test('retry restores a completed operation after a restart and can only summarize it', async () => {
  const post = await client(options => {
    const prompt = JSON.stringify(options.prompt)
    assert.match(prompt, /重新启动实例 A/)
    assert.match(prompt, /已重启目标/)
    assert.equal(options.tools?.some(tool => tool.name.startsWith('multi_awe_')) ?? false, false)
    return reply('已完成。')
  })
  const sessionId = randomUUID()
  const restored = await events(await post('/turn', {
    sessionId, requestId: randomUUID(), input: { type: 'retry' },
    history: [{ role: 'user', text: '重新启动实例 A' }, { role: 'assistant', text: '已重启目标。', hasToolResult: true }],
  }))
  assert.deepEqual(restored, [{ type: 'text', text: '已完成。' }, { type: 'done' }])
  assert.equal((await post('/turn/reset', { sessionId })).status, 200)
  const missing = await post('/turn', { sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId: 'old', output: { status: 'ok', message: '已完成' } } })
  assert.equal(missing.status, 409)
  assert.equal((await missing.json()).code, 'TOOL_CONTEXT_LOST')
})

test('a restarted service uses the saved message permission when retrying an unfinished turn', async () => {
  const post = await client(options => options.prompt.at(-1).role === 'tool' ? reply('完成') : [
    workspaceCall('clock', { action: 'runCommand', command: 'time /t' }),
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  for (const permission of ['full', undefined]) {
    const sessionId = randomUUID()
    const [tool] = await events(await post('/turn', {
      sessionId, requestId: randomUUID(), permission, input: { type: 'retry' },
      history: [{ role: 'user', text: '现在几点' }],
    }))
    assert.equal(tool.type, permission === 'full' ? 'local-result' : 'tool')
    if (permission === 'full') assert.equal(tool.output.status, 'ok')
    else assert.equal((await post('/turn/local', { sessionId, toolCallId: tool.toolCallId, decision: 'approve' })).status, 403)
    await post('/turn/reset', { sessionId })
  }
})

test('two calls from one model step reach the desktop one at a time', { timeout: 20_000 }, async () => {
  let calls = 0
  const post = await client(() => {
    if (calls++) return reply('已获取结果。')
    return [
      ...['one', 'two'].map(toolCallId => ({
        type: 'tool-call', toolCallId, toolName: 'multi_awe_query', input: '{"action":"listInstances"}',
      })),
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const sessionId = randomUUID()
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), permission: 'full', input }).then(events)
  const tools = response => response.filter(event => event.type === 'tool').map(event => event.toolCallId)
  const first = tools(await turn({ type: 'message', text: '列出实例' }))
  assert.equal(first.length, 1)
  const output = { status: 'ok', message: '完成查询' }
  const second = tools(await turn({ type: 'tool-result', toolCallId: first[0], output }))
  assert.equal(second.length, 1)
  assert.notEqual(second[0], first[0])
  assert.deepEqual(await turn({ type: 'tool-result', toolCallId: second[0], output }),
    [{ type: 'text', text: '已获取结果。' }, { type: 'done' }])
})

async function localTurn({ operation, message, permission, review, onResume, resolvedPath }) {
  const sessionId = randomUUID()
  let steps = 0
  const post = await client(options => {
    const contents = JSON.stringify(options.prompt)
    if (contents.includes('独立审批者')) {
      assert.ok(!options.tools?.length)
      assert.ok(review, 'unexpected reviewer invocation')
      return reply(review(options.prompt))
    }
    if (steps++) {
      onResume?.(contents)
      return reply('完成')
    }
    const names = options.tools.map(tool => tool.name)
    assert.deepEqual(names.sort(), [...expectedWorkspaceNames, ...Object.keys(expectedDesktopActions), 'ask_user', 'web_fetch', 'web_search',
      'skill', 'skill_search', 'skill_read'].sort())
    return [
      workspaceCall('provider-local', operation),
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const result = await events(await post('/turn', { sessionId, requestId: randomUUID(), permission, input: { type: 'message', text: message } }))
  const expectedInput = resolvedPath ? { ...operation, resolvedPath } : operation
  const direct = result.find(event => event.type === 'local-result' && event.input)
  if (direct) {
    assert.deepEqual(direct.input, expectedInput)
    assert.equal(result.some(event => event.type === 'tool'), false)
    return { direct: direct.output, result }
  }
  const event = result.find(event => event.type === 'tool')
  assert.deepEqual(event?.input, expectedInput, JSON.stringify(result))
  const { toolCallId } = event
  const decide = decision => post('/turn/local', { sessionId, toolCallId, decision })
  const resume = (output, extra = {}) => post('/turn', {
    sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId, output }, ...extra,
  })
  return {
    event, post, sessionId, toolCallId, decide, resume,
    async finish(decision) {
      const receipt = await (await decide(decision)).json()
      const stream = await events(await resume(receipt))
      const result = stream.find(item => item.type === 'local-result' && item.toolCallId === toolCallId)
      assert.ok(result, JSON.stringify(stream))
      return result.output
    },
  }
}

test('manual workspace-relative write shows the resolved path, executes once and resumes with the server result', { timeout: 30_000 }, async () => {
  const operation = { action: 'writeFile', path: 'note.txt', content: '中文内容' }
  const path = join(workspacePath, operation.path)
  const turn = await localTurn({ operation, resolvedPath: path, message: '写入文件 note.txt: 中文内容', onResume: prompt => {
    assert.match(prompt, /Wrote/)
    assert.doesNotMatch(prompt, /客户端伪造/)
  } })
  assert.equal(turn.event.requiresConfirmation, true)
  const waiting = await turn.decide('status')
  assert.equal(waiting.status, 409)
  assert.equal((await waiting.json()).code, 'LOCAL_DECISION_MISSING')
  await assert.rejects(readFile(path), { code: 'ENOENT' })
  const forged = { status: 'ok', message: '客户端伪造' }
  assert.equal((await turn.resume(forged)).status, 409)
  assert.equal((await turn.decide('approve')).status, 403)
  assert.equal((await turn.post('/turn/local', { sessionId: turn.sessionId, toolCallId: turn.toolCallId, decision: 'confirm', operation })).status, 400)
  const outputs = await Promise.all([turn.decide('confirm'), turn.decide('confirm')].map(async request => (await request).json()))
  assert.deepEqual(outputs[1], outputs[0])
  assert.equal(outputs[0].status, 'pending')
  assert.deepEqual(await (await turn.decide('status')).json(), outputs[0])
  assert.equal((await turn.resume(forged, { permission: 'full' })).status, 409)
  const retryId = { requestId: randomUUID() }
  const stream = await events(await turn.resume(forged, retryId))
  assert.equal(stream[0].output.status, 'ok')
  assert.deepEqual(stream.slice(1), [{ type: 'text', text: '完成' }, { type: 'done' }])
  assert.equal(await readFile(path, 'utf8'), '中文内容')
  await writeFile(path, '用户另存')
  assert.deepEqual(await events(await turn.resume(forged, retryId)), stream)
  assert.equal(await readFile(path, 'utf8'), '用户另存')
  assert.equal((await turn.decide('confirm')).status, 409)
})

test('automatic denial cancels the exact file read without offering an override', { timeout: 30_000 }, async () => {
  const operation = { action: 'readFile', path: join(tmpdir(), 'unread-' + randomUUID()) }
  let reviews = 0
  const turn = await localTurn({ operation, permission: 'auto', message: '读取 ' + operation.path, review: prompt => {
    const { tool, userRequest, operation: reviewed } = JSON.parse(prompt.filter(m => m.role === 'user').at(-1).content[0].text)
    assert.equal(tool, 'read_file')
    assert.equal(userRequest, '读取 ' + operation.path)
    assert.deepEqual(reviewed, operation)
    reviews++
    return '{"decision":"deny","reason":"拒绝读文件"}'
  } })
  const denied = turn.direct
  assert.equal(denied.status, 'cancelled')
  assert.equal(denied.approval.approved, false)
  assert.equal(denied.approval.reason, '拒绝读文件')
  assert.equal(reviews, 1)
})

test('native PowerShell binary write and Base64 read deliver exact bytes through approval and model continuation', { timeout: 20_000, skip: process.platform !== 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-binary-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sample.bin')
  const bytes = Buffer.from([0, 254, 161, 65, 0, 255])
  const content = bytes.toString('base64')
  const write = await localTurn({
    operation: { action: 'runCommand', shell: 'cmd', cwd: root,
      command: 'powershell.exe -NoProfile -Command "[IO.File]::WriteAllBytes(\'sample.bin\',[Convert]::FromBase64String(\'' + content + '\'))"' },
    message: '保存二进制样例', permission: 'manual',
  })
  const saved = await write.finish('confirm')
  assert.equal(saved.status, 'ok')
  assert.deepEqual(await readFile(path), bytes)
  const read = await localTurn({
    operation: { action: 'readFile', path, encoding: 'base64' },
    message: '查看二进制样例', permission: 'manual', onResume: prompt => assert.ok(prompt.includes(content)),
  })
  const loaded = await read.finish('confirm')
  assert.equal(loaded.status, 'ok')
  assert.equal(loaded.data.split('\n').at(-1), content)
})

test('create-only writes can run directly and an overwrite needs user confirmation followed by an allow', async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-reviewed-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [overwrite, decision] of [[false, 'allow'], [true, 'allow'], [true, 'deny']]) {
    let reviews = 0
    const operation = { action: 'writeFile', path: join(root, `${overwrite}-${decision}`), content: '完整的新文件内容', overwrite }
    if (overwrite) await writeFile(operation.path, '原有内容')
    const turn = await localTurn({ operation, permission: 'auto', message: '写个说明', review: prompt => {
      const review = JSON.parse(prompt.find(message => message.role === 'user').content[0].text)
      assert.deepEqual(review.operation, operation)
      assert.equal(review.risk.level, overwrite ? 'high' : 'low')
      assert.equal(review.authorization.source, overwrite ? 'confirmation' : 'request')
      reviews++
      return JSON.stringify({ decision, reason: decision })
    } })
    if (!overwrite) assert.equal(turn.direct.approval.approved, true)
    else {
      assert.equal(reviews, 0)
      assert.equal(await readFile(operation.path, 'utf8'), '原有内容')
      assert.match(turn.event.reviewReason, /覆盖现有内容/)
      const receipts = await Promise.all([turn.decide('confirm'), turn.decide('confirm')].map(async r => (await r).json()))
      assert.deepEqual(receipts[0], receipts[1])
      const stream = await events(await turn.resume(receipts[0]))
      assert.equal(stream[0].output.status, decision === 'allow' ? 'ok' : 'cancelled')
      assert.equal(stream[0].output.approval.approved, decision === 'allow')
      assert.ok(stream[0].output.approval.audit.confirmedAt)
    }
    assert.equal(reviews, 1)
    assert.equal(await readFile(operation.path, 'utf8'), decision === 'allow' ? operation.content : '原有内容')
  }
})

test('full permission reads an explicit file, and declining or aborting a proposed command prevents execution', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-full-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'source.txt')
  await writeFile(path, '已读取的内容')
  const read = await localTurn({ operation: { action: 'readFile', path }, permission: 'full', message: '读取 ' + path })
  assert.match(read.direct.data, /已读取的内容/)
  const operation = { action: 'runCommand', shell: 'cmd', command: 'echo forbidden>unconfirmed.txt', cwd: root }
  const turn = await localTurn({ operation, permission: 'manual', message: '处理工作目录' })
  assert.equal(turn.event.requiresConfirmation, true)
  assert.equal((await turn.decide('approve')).status, 403)
  assert.equal((await (await turn.decide('decline')).json()).status, 'cancelled')
  assert.equal((await (await turn.decide('confirm')).json()).status, 'cancelled')
  assert.equal((await turn.post('/turn/abort', { sessionId: turn.sessionId })).status, 200)
  assert.equal((await turn.decide('confirm')).status, 409)
  await assert.rejects(readFile(join(root, 'unconfirmed.txt')), { code: 'ENOENT' })
})

test('explicit CMD and PowerShell commands return real stdout and exit codes through suspended turns',
  { timeout: 30_000, skip: process.platform !== 'win32' }, async () => {
    for (const [command, expected] of [['echo cmd-result', 'cmd-result'], ['powershell.exe -NoProfile -Command "Write-Output shell-result"', 'shell-result']]) {
      const turn = await localTurn({ operation: { action: 'runCommand', shell: 'cmd', command },
        resolvedPath: workspacePath, permission: 'full', message: 'cmd: ' + command })
      const result = turn.direct
      assert.equal(result.status, 'ok', JSON.stringify(result))
      assert.equal(result.data.trim(), expected)
    }
  })

test('switching from manual to full in the same chat runs both CMD clock queries without confirmation',
  { timeout: 30_000, skip: process.platform !== 'win32' }, async () => {
    const sessionId = randomUUID()
    const post = await client(options => {
      if (options.prompt.at(-1).role === 'tool') return reply('查询完成')
      return [
        ...['echo %TIME%', 'time /t'].map(command => workspaceCall(randomUUID(), { action: 'runCommand', command })),
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
      ]
    })
    const send = (permission, input) => post('/turn', { sessionId, requestId: randomUUID(), permission, input }).then(events)
    const decide = (call, decision) => post('/turn/local', { sessionId, toolCallId: call.toolCallId, decision })
    for (const permission of ['manual', 'full', 'manual']) {
      let stream = await send(permission, { type: 'message', text: '现在几点' })
      const receipts = stream.filter(item => item.type === 'local-result')
      if (permission === 'full') assert.equal(stream.some(item => item.type === 'tool'), false)
      else for (let i = 0; i < 2; i++) {
        const event = stream.find(item => item.type === 'tool')
        assert.equal(event.requiresConfirmation, true)
        assert.equal((await decide(event, 'approve')).status, 403)
        const output = await (await decide(event, 'decline')).json()
        stream = await send(permission, { type: 'tool-result', toolCallId: event.toolCallId, output })
        receipts.push(...stream.filter(item => item.type === 'local-result'))
      }
      assert.deepEqual(stream.at(-2), { type: 'text', text: '查询完成' })
      assert.equal(receipts.length, 2)
      for (const {output} of receipts) {
        assert.equal(output.status, permission === 'full' ? 'ok' : 'cancelled')
        if (permission === 'full') assert.match(output.data, /\d{1,2}:\d{2}/)
      }
    }
  })

test('manual mode requests separate approval for duplicate writes and replays a disconnected call', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-repeat-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const operation = { action: 'writeFile', path: join(root, 'result'), content: 'once' }
  let step = 0
  const post = await client(() => step++ ? reply('完成') : [
    ...['first', 'second'].map(toolCallId => workspaceCall(toolCallId, operation)),
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  const sessionId = randomUUID()
  const message = { sessionId, requestId: randomUUID(), permission: 'manual', input: { type: 'message', text: '写入 ' + operation.path + ': once' } }
  const [first] = await events(await post('/turn', message))
  assert.deepEqual((await events(await post('/turn', message)))[0], first)
  assert.equal(first.requiresConfirmation, true)
  const resolve = (call, decision) => post('/turn/local', { sessionId, toolCallId: call.toolCallId, decision })
  const resume = (call, output) => post('/turn', { sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId: call.toolCallId, output } }).then(events)
  const wrote = await (await resolve(first, 'confirm')).json()
  assert.equal(wrote.status, 'pending')
  const second = (await resume(first, wrote)).find(item => item.type === 'tool')
  assert.equal(second.requiresConfirmation, true)
  assert.notEqual(first.toolCallId, second.toolCallId)
  assert.equal((await resolve(second, 'approve')).status, 403)
  assert.equal((await resolve(first, 'approve')).status, 409)
  const denied = await (await resolve(second, 'decline')).json()
  assert.equal(denied.status, 'cancelled')
  assert.deepEqual((await resume(second, denied)).slice(-2), [{ type: 'text', text: '完成' }, { type: 'done' }])
  assert.equal(await readFile(operation.path, 'utf8'), 'once')
})

test('reset during AI review releases the old call without running it', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-reset-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const operation = { action: 'writeFile', path: join(root, 'untouched'), content: 'discard', overwrite: false }
  let enter, release
  const reviewing = new Promise(resolve => { enter = resolve })
  const wait = new Promise(resolve => { release = resolve })
  const post = await client(async options => {
    if (JSON.stringify(options.prompt).includes('独立审批者')) {
      enter()
      await wait
      return reply('{"decision":"allow","reason":"允许"}')
    }
    return [
      workspaceCall('old', operation),
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const sessionId = randomUUID()
  const result = post('/turn', { sessionId, permission: 'auto', requestId: randomUUID(), input: { type: 'message', text: '写说明' } }).then(events)
  await reviewing
  assert.equal((await post('/turn/reset', { sessionId })).status, 200)
  release()
  const ended = await result
  assert.ok(!ended.some(event => event.type === 'tool'))
  await assert.rejects(readFile(operation.path), { code: 'ENOENT' })
})

test('one step can contain both a workspace approval and a MultiAWE suspension', { timeout: 16_000 }, async () => {
  for (const workspaceFirst of [true, false]) {
    let steps = 0
    const post = await client(() => {
      if (steps++) return reply('已完成两项查询')
      const calls = [
        workspaceCall('clock', { action: 'runCommand', command: 'time /t' }),
        { type: 'tool-call', toolCallId: 'instances', toolName: 'multi_awe_query', input: '{"action":"listInstances"}' },
      ]
      return [...(workspaceFirst ? calls : calls.reverse()), { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }]
    })
    const sessionId = randomUUID()
    const turn = input => post('/turn', { sessionId, requestId: randomUUID(), input }).then(events)
    let stream = await turn({ type: 'message', text: '列出实例和时间' })
    const actions = []
    const results = []
    for (let i = 0; i < 2; i++) {
      const { toolCallId, input } = stream.find(event => event.type === 'tool')
      actions.push(input.action)
      if (input.action === 'listInstances') {
        const response = await post('/turn/desktop', { sessionId, toolCallId, confirmed: true, operation: { action: input.action, parameters: {} } })
        assert.equal((await response.json()).decision, 'allow')
      }
      const output = input.action !== 'listInstances'
        ? await (await post('/turn/local', { sessionId, toolCallId, decision: 'confirm' })).json()
        : { status: 'ok', message: '已列出实例' }
      stream = await turn({ type: 'tool-result', toolCallId, output })
      results.push(...stream.filter(event => event.type === 'local-result'))
    }
    assert.deepEqual(actions.sort(), ['listInstances', 'runCommand'])
    assert.ok(stream.some(event => event.type === 'text' && event.text === '已完成两项查询'), JSON.stringify(stream))
    assert.equal(results.length, 1)
    if (process.platform === 'win32') assert.match(results.find(event => event.output.data).output.data, /\d{1,2}:\d{2}/)
  }
})

test('native command_exit supplies the real status even if stdout resembles an exit message', { skip: process.platform !== 'win32' }, async () => {
  for (const [command, code] of [['echo Exit code: 7', 0], ['exit /b 7', 7]]) {
    const turn = await localTurn({ operation: { action: 'runCommand', shell: 'cmd', command }, resolvedPath: workspacePath, message: '执行命令' })
    const output = await turn.finish('confirm')
    assert.equal(output.status, code === 0 ? 'ok' : 'error')
    assert.match(output.message, new RegExp(String(code) + '$'))
  }
})

test('desktop approval preserves native edit arguments, declined deletes and failed patch results', async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-workspace-card-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sample.ts')
  await writeFile(path, 'const original = 1;\n')
  const ast = await localTurn({ operation: { action: 'workspaceTool', tool: 'ast_edit',
    args: { path, transform: 'rename', targetName: 'original', newName: 'updated' } }, message: '整理代码' })
  assert.equal((await ast.decide('approve')).status, 403)
  assert.equal((await ast.finish('confirm')).status, 'ok')
  assert.equal(await readFile(path, 'utf8'), 'const updated = 1;\n')
  const remove = await localTurn({ operation: { action: 'workspaceTool', tool: 'delete', args: { path: root, recursive: true } },
    message: '整理代码', permission: 'manual' })
  assert.equal(remove.event.requiresConfirmation, true)
  assert.equal((await remove.finish('decline')).status, 'cancelled')
  const patch = ['*** Begin Patch', '*** Update File: ' + path, '@@', '-missing', '+replaced', '*** End Patch'].join('\n')
  const invalid = await localTurn({ operation: { action: 'workspaceTool', tool: 'apply_patch', args: { patch } },
    resolvedPath: workspacePath, message: '应用修改' })
  assert.equal((await invalid.finish('confirm')).status, 'error')
  assert.equal(await readFile(path, 'utf8'), 'const updated = 1;\n')
})

test('background PIDs survive subsequent messages and reset stops the real process', { skip: process.platform !== 'win32', timeout: 20_000 }, async t => {
  const sessionId = randomUUID()
  let operation
  const post = await client(options => options.prompt.at(-1).role === 'tool' ? reply('完成') : [
    workspaceCall(randomUUID(), operation), { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  t.after(() => post('/turn/reset', { sessionId }))
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), permission: 'manual', input }).then(events)
  async function run(args) {
    operation = args
    const [event] = await turn({ type: 'message', text: '执行这项本机操作' })
    assert.deepEqual(event.input, args.action === 'runCommand' ? { ...args, resolvedPath: workspacePath } : args)
    const receipt = await (await post('/turn/local', { sessionId, decision: 'confirm', toolCallId: event.toolCallId })).json()
    const stream = await turn({ type: 'tool-result', toolCallId: event.toolCallId, output: receipt })
    const output = stream.find(item => item.type === 'local-result')?.output
    assert.equal(output?.status, 'ok', JSON.stringify(stream))
    return output.data
  }
  const start = { action: 'runCommand', shell: 'cmd', background: true, timeout: 15,
    command: 'echo session-background & powershell.exe -NoProfile -Command "Start-Sleep -Seconds 12"' }
  const pid = (await run(start)).match(/PID: (\d+)/)[1]
  assert.match(await run({ action: 'workspaceTool', tool: 'get_process_output', args: { pid } }), /session-background/)
  assert.match(await run({ action: 'workspaceTool', tool: 'kill_process', args: { pid } }), /has been killed/)
  const second = Number((await run(start)).match(/PID: (\d+)/)[1])
  assert.doesNotThrow(() => process.kill(second, 0))
  assert.equal((await post('/turn/reset', { sessionId })).status, 200)
  assert.throws(() => process.kill(second, 0), { code: 'ESRCH' })
})

test('configured maximum steps bounds the native tool loop across desktop continuations', { timeout: 20_000 }, async () => {
  let calls = 0
  const post = await client(() => [
    { type: 'tool-call', toolCallId: 'step-' + (++calls), toolName: 'multi_awe_query', input: '{"action":"listInstances"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  await post('', { model: 'openai/gpt-5', apiKey: 'test-key', maxSteps: 2 })
  const sessionId = randomUUID()
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), permission: 'full', input }).then(events)
  let stream = await turn({ type: 'message', text: '查询状态' })
  for (let i = 0; i < 3 && stream.some(event => event.type === 'tool'); i++) {
    stream = await turn({ type: 'tool-result', toolCallId: stream.find(e => e.type === 'tool').toolCallId, output: { status: 'ok', message: '完成' } })
  }
  assert.ok(calls <= 2, 'the run performed ' + calls + ' model calls')
  assert.deepEqual(stream, [{ type: 'done' }])
})

test('an invalid review prevents a confirmed action and abort invalidates the pending call', async () => {
  const post = await client(({ prompt }) => JSON.stringify(prompt).includes('独立审批者') ? reply('大概可以')
    : [{ type: 'tool-call', toolCallId: 'remove', toolName: 'multi_awe_config', input: '{"action":"removeInstance","target":"A"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }])
  const sessionId = randomUUID()
  const [event] = await events(await post('/turn', { sessionId, requestId: randomUUID(), permission: 'auto', input: { type: 'message', text: '移除 A' } }))
  assert.equal(event.input.action, 'removeInstance')
  const authorize = confirmed => post('/turn/desktop', { sessionId, toolCallId: event.toolCallId, confirmed,
    operation: { action: 'removeInstance', target: { id: 'instance-a', name: 'A' }, parameters: {} } })
  assert.equal((await (await authorize(false)).json()).decision, 'confirm')
  const denied = await (await authorize(true)).json()
  assert.equal(denied.decision, 'deny')
  assert.match(denied.approval.reason, /未返回有效裁决/)
  const execution = await post('/turn', { sessionId, requestId: randomUUID(),
    input: { type: 'tool-result', toolCallId: event.toolCallId, output: { status: 'ok', message: '已移除' } } })
  assert.equal(execution.status, 409)
  await post('/turn/abort', { sessionId })
  assert.equal((await authorize(true)).status, 409)
})

test('restored binary file content reaches the model and is checked again on model switch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-turn-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const sessionId = randomUUID()
  const bytes = Buffer.from('%PDF-1.7\nrestored document sentinel')
  const upload = await createAttachmentStore(root).routes.request('/' + sessionId + '?name=prior.pdf', { method: 'POST', body: bytes })
  const file = await upload.json()
  let seen
  const post = await client(({ prompt }) => { seen = prompt; return reply('看到了') }, root)
  const history = [{ role: 'user', text: '上次的附件', attachmentIds: [file.id] }]
  const turn = modelId => post('/turn', { sessionId, requestId: randomUUID(), modelId, history, input: { type: 'message', text: '继续' } })
  const chunks = await events(await turn('gpt-4o'))
  assert.deepEqual(chunks, [{ type: 'text', text: '看到了' }, { type: 'done' }])
  const part = seen.filter(message => message.role === 'user').flatMap(message => message.content).find(part => part.type === 'file')
  assert.ok(part)
  assert.equal(part.mediaType, 'application/pdf')
  const raw = part.data?.data ?? part.data
  const actual = typeof raw === 'string' ? Buffer.from(raw.replace(/^data:.*?;base64,/, ''), 'base64') : Buffer.from(raw)
  assert.deepEqual(actual, bytes)
  const blocked = await turn('unrecognized-model')
  assert.equal(blocked.status, 422)
  assert.equal((await turn('unrecognized-model')).status, 422)
})

test('ask_user uses the same approval gate and resumes with text or selected labels', async () => {
  for (const [permission, selectionMode, answer] of [
    ['manual', undefined, '周五'], ['auto', 'multi_select', ['红色', '蓝色']], ['full', 'single_select', '蓝色'],
  ]) {
    let reviews = 0, steps = 0
    const args = { question: '请选择', ...(selectionMode && { selectionMode, options: [{ label: '红色' }, { label: '蓝色' }] }) }
    const post = await client(options => {
      const prompt = JSON.stringify(options.prompt)
      if (prompt.includes('独立审批者')) { reviews++; return reply('{"decision":"allow","reason":"用户要求提问"}') }
      if (steps++) { for (const value of [answer].flat()) assert.ok(prompt.includes(value)); return reply('收到回答') }
      return [{ type: 'tool-call', toolCallId: 'question', toolName: 'ask_user', input: JSON.stringify(args) },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }]
    })
    const sessionId = randomUUID()
    const send = input => post('/turn', { sessionId, requestId: randomUUID(), permission, input }).then(events)
    let stream = await send({ type: 'message', text: '请问我' })
    if (permission === 'manual') {
      const gate = stream.find(e => e.type === 'tool')
      assert.equal(gate.input.tool, 'ask_user')
      assert.equal(gate.reviewReason, undefined)
      const output = await (await post('/turn/local', { sessionId, toolCallId: gate.toolCallId, decision: 'confirm' })).json()
      stream = await send({ type: 'tool-result', toolCallId: gate.toolCallId, output })
    }
    const question = stream.find(e => e.type === 'tool')
    assert.deepEqual(question.input, args)
    const output = { status: 'ok', message: args.question, data: answer }
    const final = await send({ type: 'tool-result', toolCallId: question.toolCallId, output })
    assert.ok(final.some(e => e.type === 'text' && e.text === '收到回答'), JSON.stringify(final))
    assert.equal(reviews, permission === 'auto' ? 1 : 0)
  }
})

test('a follow-up review receives the original request and verified answers', async () => {
  const question = { question: '打开哪一个实例？', selectionMode: 'single_select', options: [{ label: 'A' }, { label: 'B' }] }
  const request = '打开我选中的实例'
  const operation = { action: 'startInstance', target: { id: 'instance-b', name: 'B' }, parameters: {} }
  let steps = 0
  const post = await client(({ prompt }) => {
    if (JSON.stringify(prompt).includes('独立审批者')) {
      const review = JSON.parse(prompt.find(message => message.role === 'user').content[0].text)
      if (review.tool !== 'ask_user') {
        assert.equal(review.userRequest, '继续')
        assert.deepEqual(review.previousRequests, [{ text: request, answers: [{ question: question.question, answer: 'B' }] }])
        assert.deepEqual(review.operation, operation)
      }
      return reply('{"decision":"allow","reason":"符合用户选择。"}')
    }
    switch (steps++) {
      case 0: return [{ type: 'tool-call', toolCallId: 'question', toolName: 'ask_user', input: JSON.stringify(question) },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }]
      case 1: return reply('已收到选择。')
      default: return [{ type: 'tool-call', toolCallId: 'start', toolName: 'multi_awe_control', input: '{"action":"startInstance","target":"B"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }]
    }
  })
  const sessionId = randomUUID()
  const send = input => post('/turn', { sessionId, requestId: randomUUID(), permission: 'auto', input }).then(events)
  const first = await send({ type: 'message', text: request })
  assert.deepEqual(first.find(event => event.type === 'tool').input, question)
  await send({ type: 'tool-result', toolCallId: 'question', output: { status: 'ok', message: question.question, data: 'B' } })
  await send({ type: 'message', text: '继续' })
  const authorize = async id => (await post('/turn/desktop', { sessionId: id, toolCallId: 'start', confirmed: false, operation })).json()
  assert.equal((await authorize(sessionId)).decision, 'allow')

  const restored = randomUUID()
  await events(await post('/turn', { sessionId: restored, requestId: randomUUID(), permission: 'auto', input: { type: 'message', text: '继续' },
    history: [{ role: 'user', text: request }, { role: 'assistant', text: '已收到选择。', userAnswers: [{ question: question.question, answer: 'B' }] }] }))
  assert.equal((await authorize(restored)).decision, 'allow')
})

test('web_search runs the native Tavily integration only after approval and honors key rotation', async t => {
  const priorBypass = process.env.NO_PROXY
  process.env.NO_PROXY = [priorBypass, '127.0.0.1'].filter(Boolean).join(',')
  t.after(() => { if (priorBypass === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = priorBypass })
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, authorization: req.headers.authorization, query: JSON.parse(body).query })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ query: 'Mastra', images: [], results: [{ title: '测试结果', url: 'https://example.com/', content: 'result', score: 1 }], response_time: 0.1 }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  let reviews = 0
  const post = await client(options => {
    if (JSON.stringify(options.prompt).includes('独立审批者')) { reviews++; return reply('{"decision":"allow","reason":"用户请求搜索"}') }
    if (options.prompt.at(-1).role === 'tool') return reply('完成')
    return [{ type: 'tool-call', toolCallId: randomUUID(), toolName: 'web_search', input: '{"query":"Mastra"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }]
  }, undefined, 'http://127.0.0.1:' + server.address().port)
  const sessionId = randomUUID()
  for (const permission of ['manual', 'auto', 'full']) {
    const apiKey = 'test-key-' + permission
    assert.deepEqual(await (await post('/tavily', { apiKey })).json(), { configured: true })
    const send = input => post('/turn', { sessionId, requestId: randomUUID(), permission, input }).then(events)
    let stream = await send({ type: 'message', text: '搜索 Mastra' })
    if (permission === 'manual') {
      const [gate] = stream
      assert.equal(gate.input.tool, 'web_search')
      assert.equal(requests.length, 0)
      const output = await (await post('/turn/local', { sessionId, toolCallId: gate.toolCallId, decision: 'decline' })).json()
      stream = await send({ type: 'tool-result', toolCallId: gate.toolCallId, output })
      assert.equal(requests.length, 0)
    } else {
      assert.ok(stream.every(e => e.type !== 'tool'))
      const result = stream.find(e => e.type === 'local-result')
      assert.ok(result.output.data?.results?.length, JSON.stringify(result))
      assert.equal(result.output.data.results[0].title, '测试结果')
      assert.deepEqual(requests.at(-1), { path: '/search', authorization: 'Bearer ' + apiKey, query: 'Mastra' })
    }
  }
  assert.equal(requests.length, 2)
  assert.equal(reviews, 1)
})

test('web_fetch and Mastra skill tools ask in manual mode and run directly in full mode', async () => {
  for (const [toolName, args] of [
    ['web_fetch', { url: 'file:///test' }], ['skill', { name: 'multi-awe' }],
    ['skill_search', { query: '实例' }], ['skill_read', { skillName: 'multi-awe', path: 'SKILL.md' }],
  ]) {
    const post = await client(options => options.prompt.at(-1).role === 'tool' ? reply('完成') : [
      { type: 'tool-call', toolCallId: randomUUID(), toolName, input: JSON.stringify(args) },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ])
    for (const permission of ['manual', 'full']) {
      const sessionId = randomUUID()
      const stream = await events(await post('/turn', { sessionId, requestId: randomUUID(), permission,
        input: { type: 'message', text: '查询资料' } }))
      const operation = stream.find(e => e.type === (permission === 'manual' ? 'tool' : 'local-result'))
      assert.equal(operation?.input.tool, toolName, JSON.stringify(stream))
      if (permission === 'manual') assert.equal(operation.requiresConfirmation, true)
      else if (toolName === 'web_fetch') assert.equal(operation.output.status, 'error')
      await post('/turn/reset', { sessionId })
    }
  }
})

test('stopping a turn aborts the provider request before the next conversation turn', { timeout: 10_000 }, async () => {
  let start
  const started = new Promise(resolve => { start = resolve })
  let stopped = false
  let calls = 0
  const post = await client(async ({ abortSignal }) => {
    if (calls++) return reply('第二轮完成')
    start()
    await new Promise(resolve => abortSignal.addEventListener('abort', resolve, { once: true }))
    stopped = true
    return reply('已中断')
  })
  const sessionId = randomUUID()
  const turn = text => post('/turn', { sessionId, requestId: randomUUID(), input: { type: 'message', text } })
  const first = await turn('等待取消')
  await started
  assert.equal((await post('/turn/abort', { sessionId })).status, 200)
  assert.ok(stopped)
  await first.text()
  const next = await events(await turn('新指令'))
  assert.deepEqual(next, [{ type: 'text', text: '第二轮完成' }, { type: 'done' }])
})
