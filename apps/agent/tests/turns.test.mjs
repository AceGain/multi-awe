import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { createAssistantApp } from '../src/app.ts'
import { createAttachmentStore } from '../src/attachments.ts'

const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } }
function reply(text) {
  return [
    { type: 'text-start', id: 'reply' },
    { type: 'text-delta', id: 'reply', delta: text },
    { type: 'text-end', id: 'reply' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage },
  ]
}
async function client(doStream, attachmentRoot) {
  const token = randomUUID()
  const app = await createAssistantApp({ token, attachmentRoot, testModel: new MockLanguageModelV4({
    doStream: async options => ({ stream: simulateReadableStream({ chunks: await doStream(options) }) }),
    doGenerate: async options => {
      const chunks = await doStream(options)
      return { content: [{ type: 'text', text: chunks.find(chunk => chunk.type === 'text-delta').delta }], finishReason: { unified: 'stop' }, usage }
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

test('a native tool suspends, is reviewed by an independent tool-free model call, and resumes exactly once', { timeout: 30_000 }, async () => {
  const sessionId = randomUUID()
  let steps = 0
  let reviews = 0
  const post = await client(options => {
    const contents = JSON.stringify(options.prompt)
    if (contents.includes('独立审批者')) {
      reviews += 1
      assert.ok(!options.tools?.length)
      assert.match(contents, /重启 B/)
      assert.match(contents, /profile-b/)
      return reply('{"decision":"allow","reason":"目标与用户指令一致。"}')
    }
    if (++steps === 1) return [
      { type: 'tool-call', toolCallId: 'restart-b', toolName: 'multiAwe', input: '{"action":"restartInstance","target":"B"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
    assert.match(contents, /已完成重启/)
    return reply('B 已重启。')
  })
  const input = { sessionId, requestId: randomUUID(), input: { type: 'message', text: '请重启 B' } }
  const first = await events(await post('/turn', input))
  assert.deepEqual(first, [{ type: 'tool', toolCallId: 'restart-b', input: { action: 'restartInstance', target: 'B' } }, { type: 'done' }])
  const review = { sessionId, toolCallId: 'restart-b', operation: { action: 'restartInstance', targetId: 'profile-b', parameters: {} } }
  assert.equal((await post('/turn/review', { ...review, sessionId: randomUUID() })).status, 409)
  assert.equal((await (await post('/turn/review', review)).json()).decision, 'allow')
  const result = { sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId: 'restart-b', output: { status: 'ok', message: '已完成重启' } } }
  const continued = await events(await post('/turn', result))
  assert.deepEqual(continued, [{ type: 'text', text: 'B 已重启。' }, { type: 'done' }])
  assert.deepEqual(await events(await post('/turn', result)), continued)
  assert.deepEqual(await events(await post('/turn', input)), [{ type: 'done' }])
  assert.equal(reviews, 1)
  assert.equal(steps, 2)
  assert.equal((await post('/turn', { ...result, requestId: randomUUID() })).status, 409)
})

test('retry restores a completed operation after a restart and can only summarize it', async () => {
  const post = await client(options => {
    const prompt = JSON.stringify(options.prompt)
    assert.match(prompt, /重新启动实例 A/)
    assert.match(prompt, /已重启目标/)
    assert.equal(options.tools?.some(tool => tool.name === 'multiAwe') ?? false, false)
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

test('two calls from one model step reach the desktop one at a time', { timeout: 20_000 }, async () => {
  let calls = 0
  const post = await client(() => {
    if (calls++) return reply('已获取结果。')
    return [
      ...['one', 'two'].map(toolCallId => ({
        type: 'tool-call', toolCallId, toolName: 'multiAwe', input: '{"action":"listInstances"}',
      })),
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const sessionId = randomUUID()
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), input }).then(events)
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

test('configured maximum steps bounds the native tool loop across desktop continuations', { timeout: 20_000 }, async () => {
  let calls = 0
  const post = await client(() => [
    { type: 'tool-call', toolCallId: 'step-' + (++calls), toolName: 'multiAwe', input: '{"action":"listInstances"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  await post('', { model: 'openai/gpt-5', apiKey: 'test-key', maxSteps: 2 })
  const sessionId = randomUUID()
  const turn = input => post('/turn', { sessionId, requestId: randomUUID(), input }).then(events)
  let stream = await turn({ type: 'message', text: '查询状态' })
  for (let i = 0; i < 3 && stream.some(event => event.type === 'tool'); i++) {
    stream = await turn({ type: 'tool-result', toolCallId: stream.find(e => e.type === 'tool').toolCallId, output: { status: 'ok', message: '完成' } })
  }
  assert.ok(calls <= 2, 'the run performed ' + calls + ' model calls')
  assert.deepEqual(stream, [{ type: 'done' }])
})

test('malformed independent reviews deny the operation and aborted calls cannot be reviewed', async () => {
  const post = await client(({ prompt }) => JSON.stringify(prompt).includes('独立审批者') ? reply('大概可以')
    : [{ type: 'tool-call', toolCallId: 'remove', toolName: 'multiAwe', input: '{"action":"removeInstance","target":"A"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }])
  const sessionId = randomUUID()
  await events(await post('/turn', { sessionId, requestId: randomUUID(), input: { type: 'message', text: '移除 A' } }))
  const review = { sessionId, toolCallId: 'remove', operation: { action: 'removeInstance', parameters: {} } }
  const denied = await (await post('/turn/review', review)).json()
  assert.equal(denied.decision, 'deny')
  assert.ok(denied.reason)
  assert.equal((await post('/turn/abort', { sessionId })).status, 200)
  assert.equal((await post('/turn/review', review)).status, 409)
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
