import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

async function localTurn({ operation, message, permission, review, onResume }) {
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
    const tool = options.tools.find(tool => tool.name === 'localComputer')
    assert.ok(tool)
    assert.equal(tool.inputSchema.type, 'object', 'providers require an object at the tool schema root')
    return [
      { type: 'tool-call', toolCallId: 'provider-local', toolName: 'localComputer', input: JSON.stringify(operation) },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const result = await events(await post('/turn', { sessionId, requestId: randomUUID(), permission, input: { type: 'message', text: message } }))
  const event = result.find(event => event.type === 'tool')
  assert.deepEqual(event?.input, operation, JSON.stringify(result))
  const { toolCallId } = event
  return {
    event, post, sessionId, toolCallId,
    decide: decision => post('/turn/local', { sessionId, toolCallId, decision }),
    resume: (output, extra = {}) => post('/turn', {
      sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId, output }, ...extra,
    }),
  }
}

test('manual local write requires confirmation, executes once and resumes with the server result', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-manual-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'note.txt')
  const operation = { action: 'writeFile', path, content: '中文内容' }
  const turn = await localTurn({ operation, message: '写入文件 ' + path + ': 中文内容', onResume: prompt => {
    assert.match(prompt, /已写入/)
    assert.doesNotMatch(prompt, /客户端伪造/)
  } })
  assert.equal(turn.event.requiresConfirmation, false)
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
  assert.equal(outputs[0].status, 'ok')
  assert.deepEqual(await (await turn.decide('status')).json(), outputs[0])
  assert.equal(await readFile(path, 'utf8'), '中文内容')
  await writeFile(path, '用户另存')
  assert.deepEqual(await (await turn.decide('confirm')).json(), outputs[0])
  assert.equal(await readFile(path, 'utf8'), '用户另存')
  assert.equal((await turn.resume(forged, { permission: 'full' })).status, 409)
  assert.deepEqual(await events(await turn.resume(forged)), [{ type: 'text', text: '完成' }, { type: 'done' }])
  assert.equal((await turn.decide('confirm')).status, 409)
})

test('auto reviews the exact read before executing and caches a denial across retries', { timeout: 30_000 }, async () => {
  const operation = { action: 'readFile', path: join(tmpdir(), 'unread-' + randomUUID()) }
  let reviews = 0
  const turn = await localTurn({ operation, permission: 'auto', message: '读取 ' + operation.path, review: prompt => {
    const { userRequest, operation: reviewed } = JSON.parse(prompt.filter(m => m.role === 'user').at(-1).content[0].text)
    assert.equal(userRequest, '读取 ' + operation.path)
    assert.deepEqual(reviewed, operation)
    reviews++
    return '{"decision":"deny","reason":"拒绝读文件"}'
  } })
  assert.equal(turn.event.requiresConfirmation, false)
  const denied = await (await turn.decide('approve')).json()
  assert.deepEqual(denied.approval, { approved: false, reason: '拒绝读文件' })
  assert.equal(denied.status, 'cancelled')
  assert.deepEqual(await (await turn.decide('confirm')).json(), denied)
  assert.equal(reviews, 1)
})

test('binary bytes survive the local tool schema, approval, execution and model continuation', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-binary-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'sample.bin')
  const bytes = Buffer.from([0, 254, 161, 65, 0, 255])
  const content = bytes.toString('base64')
  const write = await localTurn({
    operation: { action: 'writeFile', path, content, encoding: 'base64' },
    message: '保存二进制样例', permission: 'manual',
  })
  const saved = await (await write.decide('confirm')).json()
  assert.equal(saved.status, 'ok')
  assert.deepEqual(await readFile(path), bytes)
  await events(await write.resume(saved))
  const read = await localTurn({
    operation: { action: 'readFile', path, encoding: 'base64' },
    message: '查看二进制样例', permission: 'manual', onResume: prompt => assert.ok(prompt.includes(content)),
  })
  const loaded = await (await read.decide('confirm')).json()
  assert.equal(loaded.status, 'ok')
  assert.equal(loaded.data.content, content)
  await events(await read.resume(loaded))
})

test('auto reviews a model-proposed write only after the user sees and confirms its arguments', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-auto-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const operation = { action: 'writeFile', path: join(root, 'a.txt'), content: '完整的新文件内容' }
  let reviews = 0
  const turn = await localTurn({ operation, permission: 'auto', message: '帮我写个说明', review: prompt => {
    assert.match(JSON.stringify(prompt), /完整的新文件内容/)
    reviews++
    return '{"decision":"allow","reason":"用户确认了写入操作"}'
  } })
  assert.equal(turn.event.requiresConfirmation, true)
  assert.equal((await turn.decide('approve')).status, 403)
  assert.equal(reviews, 0)
  const results = await Promise.all([turn.decide('confirm'), turn.decide('confirm')].map(async request => (await request).json()))
  assert.deepEqual(results[0], results[1])
  assert.equal(results[0].approval.approved, true)
  assert.equal(reviews, 1)
  assert.equal(await readFile(operation.path, 'utf8'), operation.content)
})

test('full permission reads an explicit file, and declining or aborting a proposed command prevents execution', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-full-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'source.txt')
  await writeFile(path, '已读取的内容')
  const read = await localTurn({ operation: { action: 'readFile', path }, permission: 'full', message: '读取 ' + path })
  assert.equal((await (await read.decide('approve')).json()).data.content, '已读取的内容')
  const operation = { action: 'runCommand', shell: 'cmd', command: 'echo forbidden>unconfirmed.txt', cwd: root }
  const turn = await localTurn({ operation, permission: 'full', message: '处理工作目录' })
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
    for (const [shell, command] of [['cmd', 'echo cmd-result'], ['powershell', "Write-Output 'shell-result'"]]) {
      const turn = await localTurn({ operation: { action: 'runCommand', shell, command }, permission: 'full', message: shell + ': ' + command })
      assert.equal(turn.event.requiresConfirmation, false)
      const result = await (await turn.decide('approve')).json()
      assert.equal(result.status, 'ok', JSON.stringify(result))
      assert.equal(result.data.exitCode, 0)
      assert.equal(result.data.stdout.trim(), shell === 'cmd' ? 'cmd-result' : 'shell-result')
      assert.deepEqual(await events(await turn.resume(result)), [{ type: 'text', text: '完成' }, { type: 'done' }])
    }
  })

test('parallel duplicate writes consume a literal instruction once, while reconnections replay the same call', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-repeat-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const operation = { action: 'writeFile', path: join(root, 'result'), content: 'once' }
  let step = 0
  const post = await client(() => step++ ? reply('完成') : [
    ...['first', 'second'].map(toolCallId => ({ type: 'tool-call', toolCallId, toolName: 'localComputer', input: JSON.stringify(operation) })),
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ])
  const sessionId = randomUUID()
  const message = { sessionId, requestId: randomUUID(), permission: 'full', input: { type: 'message', text: '写入 ' + operation.path + ': once' } }
  const [first] = await events(await post('/turn', message))
  assert.deepEqual((await events(await post('/turn', message)))[0], first)
  assert.equal(first.requiresConfirmation, false)
  const resolve = (call, decision) => post('/turn/local', { sessionId, toolCallId: call.toolCallId, decision })
  const resume = (call, output) => post('/turn', { sessionId, requestId: randomUUID(), input: { type: 'tool-result', toolCallId: call.toolCallId, output } }).then(events)
  const wrote = await (await resolve(first, 'approve')).json()
  assert.equal(wrote.status, 'ok')
  const [second] = await resume(first, wrote)
  assert.equal(second.requiresConfirmation, true)
  assert.notEqual(first.toolCallId, second.toolCallId)
  assert.equal((await resolve(second, 'approve')).status, 403)
  assert.equal((await resolve(first, 'approve')).status, 409)
  const denied = await (await resolve(second, 'decline')).json()
  assert.equal(denied.status, 'cancelled')
  assert.deepEqual(await resume(second, denied), [{ type: 'text', text: '完成' }, { type: 'done' }])
  assert.equal(await readFile(operation.path, 'utf8'), 'once')
})

test('reset during AI review releases the old call without running it', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'multi-awe-local-reset-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const operation = { action: 'writeFile', path: join(root, 'untouched'), content: 'discard' }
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
      { type: 'tool-call', toolCallId: 'old', toolName: 'localComputer', input: JSON.stringify(operation) },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
  })
  const sessionId = randomUUID()
  const [event] = await events(await post('/turn', { sessionId, permission: 'auto', requestId: randomUUID(), input: { type: 'message', text: '写说明' } }))
  const request = { sessionId, toolCallId: event.toolCallId, decision: 'confirm' }
  const result = post('/turn/local', request)
  await reviewing
  assert.equal((await post('/turn/reset', { sessionId })).status, 200)
  release()
  assert.equal((await (await result).json()).status, 'cancelled')
  assert.equal((await post('/turn/local', request)).status, 409)
  await assert.rejects(readFile(operation.path), { code: 'ENOENT' })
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
