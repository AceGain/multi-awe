import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createAssistantApp } from '../src/app.ts'

const summaryChunks = ['检查了', '当前设置。']
const answer = '设置已确认。'
const usage = { input_tokens: 8, output_tokens: 4 }

function responsesFixture(model) {
  const reasoning = { id: 'rs_fixture', type: 'reasoning', encrypted_content: 'private-ciphertext', summary: [] }
  const summary = { type: 'summary_text', text: summaryChunks.join('') }
  const message = { id: 'msg_fixture', type: 'message', role: 'assistant', content: [] }
  const completedMessage = { ...message, content: [{ type: 'output_text', text: answer, annotations: [] }] }
  const completed = { id: 'resp_fixture', model, created_at: 1, status: 'completed', output: [completedMessage], usage }
  const part = { item_id: reasoning.id, output_index: 0, summary_index: 0 }
  return {
    stream: [
      { type: 'response.created', response: { ...completed, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: reasoning },
      { type: 'response.reasoning_summary_part.added', ...part, part: { ...summary, text: '' } },
      { type: 'response.reasoning_text.delta', item_id: reasoning.id, output_index: 0, content_index: 0, delta: 'private-raw-reasoning' },
      ...summaryChunks.map(delta => ({ type: 'response.reasoning_summary_text.delta', ...part, delta })),
      { type: 'response.reasoning_summary_part.done', ...part, part: summary },
      { type: 'response.output_item.done', output_index: 0, item: { ...reasoning, summary: [summary] } },
      { type: 'response.output_item.added', output_index: 1, item: message },
      { type: 'response.output_text.delta', item_id: message.id, output_index: 1, content_index: 0, delta: answer },
      { type: 'response.output_item.done', output_index: 1, item: completedMessage },
      { type: 'response.completed', response: completed },
    ],
  }
}

function messagesFixture(model, includeThinking = true) {
  const message = { id: 'msg_fixture', type: 'message', role: 'assistant', model, stop_sequence: null, usage }
  const textIndex = includeThinking ? 2 : 0
  return {
    stream: [
      { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
      ...(includeThinking ? [
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        ...summaryChunks.map(thinking => ({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } })),
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'private-signature' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'private-redacted-data' } },
        { type: 'content_block_stop', index: 1 },
      ] : []),
      { type: 'content_block_start', index: textIndex, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: textIndex, delta: { type: 'text_delta', text: answer } },
      { type: 'content_block_stop', index: textIndex },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
      { type: 'message_stop' },
    ],
  }
}

function chatFixture(model, reasoningChunks = []) {
  const metadata = { id: 'chatcmpl-fixture', model, created: 1 }
  const chunk = (delta, finish_reason = null) => ({
    ...metadata, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
  })
  return {
    stream: [
      chunk({ role: 'assistant' }),
      ...reasoningChunks.map(text => chunk({ reasoning_content: text })),
      chunk({ content: answer }), chunk({}, 'stop'),
    ],
  }
}

async function providerClient(t, { model, api, provider = 'custom' }, respond) {
  const captured = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    captured.push({ path: request.url, body })
    const fixture = respond(body)
    if (!fixture.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(fixture))
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const event of fixture.stream) {
      if (event.type) response.write(`event: ${event.type}\n`)
      response.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    if (api === 'chat') response.write('data: [DONE]\n\n')
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const token = randomUUID()
  const app = await createAssistantApp({ token })
  t.after(() => app.close())
  const post = (path, body) => app.request(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Origin: 'http://tauri.localhost', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const configured = await post('/api/assistant', {
    provider, model, api, apiKey: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  })
  assert.equal(configured.status, 200, await configured.clone().text())
  assert.deepEqual(captured, [])
  return { post, captured }
}

async function runFixture(t, { model, api, reasoningEffort, fixture, endpoint, expectSummary = true, expectedKind }) {
  const { post, captured } = await providerClient(t, { model, api }, () => fixture)
  const turn = { sessionId: randomUUID(), requestId: randomUUID(), reasoningEffort, input: { type: 'message', text: '请检查当前设置。' } }
  const read = async () => {
    const response = await post('/api/assistant/turn', turn)
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.text()).trim().split('\n').map(line => JSON.parse(line))
  }
  const events = await read()
  assert.deepEqual(events.at(-1), { type: 'done' }, JSON.stringify(events))
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), answer)
  assert.doesNotMatch(JSON.stringify(events), /private-/)
  const summaries = events.filter(e => e.type === 'reasoning-summary')
  assert.deepEqual(summaries.map(e => e.text), expectSummary ? summaryChunks : [])
  if (expectSummary) {
    assert.equal(typeof summaries[0].id, 'string')
    assert.ok(summaries[0].id.length)
    assert.ok(summaries.every(e => e.id === summaries[0].id))
    if (expectedKind) assert.ok(summaries.every(e => e.kind === expectedKind))
    assert.ok(events.indexOf(summaries.at(-1)) < events.findIndex(e => e.type === 'text'))
  }
  assert.deepEqual(await read(), events)
  assert.deepEqual(captured.map(request => request.path), [endpoint])
  const { body } = captured[0]
  assert.match(JSON.stringify(body), /请检查当前设置。/)
  const tools = body.tools.map(tool => tool.function ?? tool)
  const desktop = tools.filter(tool => tool.name?.startsWith('multi_awe_'))
  assert.deepEqual(desktop.map(tool => tool.name).sort(), [
    'multi_awe_codex', 'multi_awe_config', 'multi_awe_control', 'multi_awe_migration', 'multi_awe_query',
  ])
  assert.equal(tools.some(tool => tool.name === 'multiAwe'), false)
  for (const tool of desktop) {
    const schema = tool.parameters ?? tool.input_schema
    assert.equal(schema.type, 'object')
    assert.deepEqual(schema.required, ['action'])
  }
  return body
}

test('Responses requests a public summary at default effort and replays it with the final answer', async t => {
  const model = 'gpt-5'
  const body = await runFixture(t, { model, api: 'responses', fixture: responsesFixture(model), endpoint: '/v1/responses' })
  assert.deepEqual(body.reasoning, { summary: 'auto' })
})

test('OpenAI Responses null placeholders reach manual approval, automatic review and the same desktop card', { timeout: 20_000 }, async t => {
  const toolName = 'multi_awe_query'
  const toolCallId = 'call_list'
  const model = 'gpt-5'
  const args = { action: 'listInstances', target: null, proxyMode: null, proxyAddress: null, folder: null }
  const operation = { action: 'listInstances' }
  const verdict = { decision: 'allow', reason: '用户请求列出实例。' }
  const { post, captured } = await providerClient(t, { provider: 'openai', api: 'responses', model }, body => {
    const base = { id: 'resp_fixture', object: 'response', model, created_at: 1, status: 'completed', usage: { ...usage, total_tokens: 12 } }
    if (!body.stream) return { ...base, output: [{ type: 'message', id: 'msg_review', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: JSON.stringify(verdict), annotations: [] }] }] }
    if (body.input.some(item => item.type === 'function_call_output')) return responsesFixture(model)
    const item = { type: 'function_call', id: 'fc_list', call_id: toolCallId, name: toolName, arguments: JSON.stringify(args), status: 'completed' }
    const part = { item_id: item.id, output_index: 0 }
    return { stream: [
      { type: 'response.created', response: { ...base, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } },
      { type: 'response.function_call_arguments.delta', ...part, delta: item.arguments },
      { type: 'response.function_call_arguments.done', ...part, arguments: item.arguments, name: toolName },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { ...base, output: [item] } },
    ] }
  })
  for (const permission of ['manual', 'auto', 'full']) {
    const sessionId = randomUUID()
    const before = captured.length
    const turn = async input => {
      const response = await post('/api/assistant/turn', { sessionId, requestId: randomUUID(), permission, input })
      assert.equal(response.status, 200, await response.clone().text())
      return (await response.text()).trim().split('\n').map(line => JSON.parse(line))
    }
    const first = await turn({ type: 'message', text: '请列出实例。' })
    const schema = captured[before].body.tools.find(tool => tool.name === toolName).parameters
    assert.deepEqual(new Set(schema.required), new Set(Object.keys(args)))
    for (const [key, value] of Object.entries(args)) {
      if (value === null) assert.ok(schema.properties[key].anyOf.some(branch => branch.type === 'null'), key)
    }
    let card = first.find(event => event.type === 'tool')
    assert.ok(card, JSON.stringify({ events: first, modelInput: captured.at(-1).body.input.filter(item => item.type === 'function_call_output') }))
    if (permission === 'manual') {
      assert.equal(card.requiresConfirmation, true)
      assert.deepEqual(card.input, { action: 'agentTool', tool: 'multiAwe', args: operation })
      const receipt = await post('/api/assistant/turn/local', { sessionId, toolCallId: card.toolCallId, decision: 'confirm' })
      assert.equal(receipt.status, 200)
      const continued = await turn({ type: 'tool-result', toolCallId: card.toolCallId, output: await receipt.json() })
      card = continued.find(event => event.type === 'tool')
    }
    assert.equal(card.toolCallId, toolCallId)
    assert.deepEqual(card.input, operation)
    const reviews = captured.slice(before).filter(({ body }) => !body.stream)
    assert.equal(reviews.length, permission === 'auto' ? 1 : 0)
    if (permission === 'auto') {
      assert.match(JSON.stringify(reviews[0].body), /独立审批者/)
      assert.deepEqual(card.approval, { approved: true, reason: verdict.reason })
    }
    const completed = await turn({ type: 'tool-result', toolCallId, output: { status: 'ok', message: '查询完成' } })
    assert.equal(completed.filter(event => event.type === 'text').map(event => event.text).join(''), answer)
    assert.match(JSON.stringify(captured.at(-1).body.input.find(item => item.type === 'function_call_output').output), /查询完成/)
  }
})

test('adaptive Claude Messages requests summarized thinking and omits signatures and redacted data', async t => {
  const model = 'claude-sonnet-4-6'
  const body = await runFixture(t, {
    model, api: 'anthropic-messages', reasoningEffort: 'medium', fixture: messagesFixture(model), endpoint: '/v1/messages',
  })
  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' })
  assert.equal(body.output_config.effort, 'medium')
})

test('default Claude 4.x Messages preserves the model thinking default', async t => {
  const model = 'claude-sonnet-4-6'
  const body = await runFixture(t, {
    model, api: 'anthropic-messages', fixture: messagesFixture(model, false), endpoint: '/v1/messages', expectSummary: false,
  })
  assert.equal(body.thinking, undefined)
})

test('an unknown Responses alias can volunteer a public summary with its default request parameters', async t => {
  const model = 'agnes-3.0-flash'
  const body = await runFixture(t, { model, api: 'responses', fixture: responsesFixture(model), endpoint: '/v1/responses' })
  assert.equal(body.reasoning, undefined)
})

test('unknown Chat Completions reasoning_content is excluded from the turn and its replay', async t => {
  const model = 'unknown-chat-model'
  const body = await runFixture(t, {
    model, api: 'chat', fixture: chatFixture(model, ['private-chat-reasoning']), endpoint: '/v1/chat/completions', expectSummary: false,
  })
  assert.equal(body.reasoning_effort, undefined)
})

test('Agnes 3.0 Flash explicitly enables thinking and streams it in its own block before the answer', async t => {
  const model = 'agnes-3.0-flash'
  const body = await runFixture(t, {
    model, api: 'chat', reasoningEffort: 'enabled', fixture: chatFixture(model, summaryChunks),
    endpoint: '/v1/chat/completions', expectedKind: 'thinking',
  })
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true })
  assert.equal(body.reasoning_effort, undefined)
})

test('Agnes 3.0 Flash with default thinking omits the override and can return only the answer', async t => {
  const model = 'agnes-3.0-flash'
  const body = await runFixture(t, {
    model, api: 'chat', reasoningEffort: 'default', fixture: chatFixture(model), endpoint: '/v1/chat/completions', expectSummary: false,
  })
  assert.equal(body.chat_template_kwargs, undefined)
  assert.equal(body.reasoning_effort, undefined)
})
