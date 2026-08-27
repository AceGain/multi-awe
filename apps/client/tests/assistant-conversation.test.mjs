import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deserializeConversation, GenerationError, newConversation, readConversation, saveConversation, serializeConversation, turnEvents, turnHistory } from '../src/services/assistant-conversation.ts'

test('message times round-trip and missing or damaged times preserve message content', () => {
  const session = newConversation()
  const createdAt = Date.UTC(2026, 10, 25, 1, 41)
  const endedAt = createdAt + 132_000
  const parts = [{ type: 'text', text: '保留正文' }]
  session.messages = [
    { id: 'old', role: 'user', parts },
    { id: 'valid', role: 'assistant', parts, createdAt, endedAt },
    { id: 'unfinished', role: 'assistant', parts, createdAt, endedAt: null },
    { id: 'invalid', role: 'assistant', parts, createdAt: Number.MAX_SAFE_INTEGER, endedAt: 'invalid' },
  ]
  const restored = deserializeConversation(serializeConversation(session))
  assert.deepEqual(restored.messages.map(message => message.createdAt), [undefined, createdAt, createdAt, undefined])
  assert.deepEqual(restored.messages.map(message => message.endedAt), [undefined, endedAt, null, undefined])
  assert.deepEqual(restored.messages.map(message => message.parts), [parts, parts, parts, parts])
})

test('legacy messages and completed tool results survive migration without issuing a new call', () => {
  const records = new Map([['multi-awe.assistant.session.v1', JSON.stringify({ draft: '草稿', messages: [
    { id: 'u', role: 'user', parts: [{ type: 'text', text: '查看实例' }] },
    { id: 'a', role: 'assistant', parts: [
      { type: 'tool-multiAwe', toolCallId: 'old', state: 'output-available', output: { status: 'ok', message: 'A、B' } },
      { type: 'tool-multiAwe', toolCallId: 'interrupted', state: 'input-available' },
    ] },
  ] })]])
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key),
  } })
  try {
    const restored = readConversation()
    assert.equal(restored.permission, 'manual')
    assert.equal(restored.draft, '草稿')
    assert.deepEqual(restored.messages[1].parts.map(part => part.output.status), ['ok', 'cancelled'])
    saveConversation(restored)
    assert.deepEqual(readConversation(), restored)
    assert.equal(records.has('multi-awe.assistant.session.v1'), false)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior)
    else delete globalThis.localStorage
  }
})

test('partially damaged v2 sessions keep valid content and store pending attachments by ID', t => {
  const key = 'multi-awe.assistant.session.v2'
  const records = new Map()
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key),
  } })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior)
    else delete globalThis.localStorage
  })
  const file = { id: crypto.randomUUID(), name: 'log.txt', size: 123, mediaType: 'text/plain' }
  const sessionId = crypto.randomUUID()
  const pending = { requestId: crypto.randomUUID(), responseId: crypto.randomUUID(), reasoningEffort: 'default',
    input: { type: 'tool-result', toolCallId: 'unknown', output: { status: 'ok', message: 'unlinked' } } }
  const rawBytes = 'data:text/plain;base64,' + 'a'.repeat(100_000)
  records.set(key, JSON.stringify({
    sessionId, draft: '待发送', permission: 'invalid', pending,
    messages: [null, { id: 'missing-parts', role: 'assistant' }, { id: 'kept', role: 'user', parts: [
      { type: 'attachment', file: { ...file, data: rawBytes } }, { type: 'tool', toolCallId: [] }, { type: 'text', text: '日志' },
    ] }],
    attachments: [undefined, { ...file, url: rawBytes }],
  }))
  const restored = readConversation()
  assert.equal(restored.permission, 'manual')
  assert.equal(restored.pending, undefined)
  assert.deepEqual(restored.attachments, [file])
  assert.deepEqual(restored.messages, [{ id: 'kept', role: 'user', parts: [
    { type: 'attachment', file }, { type: 'text', text: '日志' },
  ] }])
  restored.pending = { ...pending, input: { type: 'message', text: '读取', attachmentIds: [file.id], files: [rawBytes] } }
  saveConversation(restored)
  assert.ok(!records.get(key).includes(rawBytes))
  assert.deepEqual(readConversation().pending.input, { type: 'message', text: '读取', attachmentIds: [file.id] })
  records.set(key, '{malformed')
  records.set('multi-awe.assistant.session.v1', JSON.stringify({ draft: '旧草稿', messages: [] }))
  assert.equal(readConversation().draft, '旧草稿')
})

test('hydration sends prior attachment references and marks already-executed results', () => {
  const file = { id: 'file-id', name: 'notes.md', mediaType: 'text/markdown', size: 15 }
  const history = turnHistory([
    { id: 'with-file', role: 'user', parts: [{ type: 'attachment', file }] },
    { id: 'tool', role: 'assistant', parts: [{ type: 'tool', toolCallId: 'x', output: { status: 'ok', message: '完成' } }] },
    { id: 'new', role: 'user', parts: [{ type: 'text', text: '新的请求' }] },
  ], 'tool')
  assert.equal(history.length, 2)
  assert.deepEqual(history[0].attachmentIds, ['file-id'])
  assert.equal(history[1].hasToolResult, true)
})

test('long histories retain the last user request and completed action inside the 500-message limit', () => {
  const messages = [
    { id: 'anchor', role: 'user', parts: [{ type: 'text', text: '重启 B' }] },
    { id: 'completed', role: 'assistant', parts: [{ type: 'tool', toolCallId: 'restart', output: { status: 'ok', message: '已重启' } }] },
    ...Array.from({ length: 505 }, (_, i) => ({ id: String(i), role: 'assistant', parts: [{ type: 'text', text: String(i) }] })),
  ]
  const history = turnHistory(messages, '503')
  assert.equal(history.length, 500)
  assert.equal(history[0].text, '重启 B')
  assert.equal(history[1].hasToolResult, true)
  assert.match(history[1].text, /已重启/)
  assert.equal(history.at(-1).text, '503')
})

test('history is bounded by serialized UTF-8 bytes as well as per-message text length', () => {
  const messages = [
    { id: 'anchor', role: 'user', parts: [{ type: 'text', text: '整理资料' }] },
    { id: 'operation', role: 'assistant', parts: [
      { type: 'text', text: '\u0001'.repeat(250_000) },
      { type: 'tool', toolCallId: 'done', output: { status: 'ok', message: '已处理' } },
    ] },
    ...Array.from({ length: 5 }, (_, i) => ({
      id: String(i), role: 'assistant', parts: [{ type: 'text', text: '消息'.repeat(100_000) }],
    })),
  ]
  const history = turnHistory(messages, '4')
  assert.equal(history[0].text, '整理资料')
  assert.equal(history[1].hasToolResult, true)
  assert.match(history[1].text, /已处理/)
  assert.ok(history.every(message => message.text.length <= 200_000))
  assert.ok(Buffer.byteLength(JSON.stringify(history)) <= 1024 * 1024)
})

test('stream reader handles split UTF-8 and a final line without a newline', async () => {
  const data = new TextEncoder().encode('{"type":"text","text":"你好"}\n{"type":"done"}')
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of data) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  assert.deepEqual(await Array.fromAsync(turnEvents(response)), [{ type: 'text', text: '你好' }, { type: 'done' }])
})

test('incomplete network streams and model generation errors have different retry semantics', async () => {
  await assert.rejects(Array.fromAsync(turnEvents(new Response('{"type":"text","text":"partial"}'))), /中断/)
  await assert.rejects(Array.fromAsync(turnEvents(new Response('{"type":"error","message":"模型不可用"}'))), GenerationError)
})

test('only labeled public summary text is accepted from the reasoning stream', async () => {
  const events = body => Array.fromAsync(turnEvents(new Response(body + '\n{"type":"done"}')))
  assert.deepEqual(await events('{"type":"reasoning-summary","id":"first","text":"摘要"}'),
    [{ type: 'reasoning-summary', id: 'first', text: '摘要' }, { type: 'done' }])
  assert.deepEqual(await events('{"type":"reasoning-summary","id":"agnes","kind":"thinking","text":"思考"}'),
    [{ type: 'reasoning-summary', id: 'agnes', kind: 'thinking', text: '思考' }, { type: 'done' }])
  await assert.rejects(events('{"type":"reasoning","text":"unclassified"}'), /未知/)
  await assert.rejects(events('{"type":"reasoning-summary","id":"first","text":null}'), /未知/)
  await assert.rejects(events('{"type":"reasoning-summary","text":"缺少 ID"}'), /未知/)
  await assert.rejects(events('{"type":"reasoning-summary","id":"","text":"缺少 ID"}'), /未知/)
})
