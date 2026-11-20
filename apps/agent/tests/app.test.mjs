import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { createAssistantApp } from '../src/app.ts'

const token = randomUUID()
const headers = {
  Authorization: `Bearer ${token}`,
  Origin: 'http://tauri.localhost',
  'Content-Type': 'application/json',
}
const probeModel = new MockLanguageModelV4({
  doStream: async () => ({ stream: simulateReadableStream({ chunks: [
    { type: 'text-start', id: 'probe' },
    { type: 'text-delta', id: 'probe', delta: 'OK' },
    { type: 'text-end', id: 'probe' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: {
      inputTokens: { total: 1, noCache: 1 },
      outputTokens: { total: 1, text: 1 },
    } },
  ] }) }),
})

test('assistant configuration is authenticated and scoped to the desktop origin', async () => {
  const app = await createAssistantApp({ token, testModel: probeModel })
  assert.equal((await app.request('/api/assistant')).status, 401)
  assert.equal((await app.request('/api/assistant', { headers: { ...headers, Origin: 'https://example.com' } })).status, 403)
  assert.equal((await app.request('/api/agents', { headers })).status, 404)

  const preflight = await app.request('/api/chat', {
    method: 'OPTIONS',
    headers: {
      Origin: headers.Origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), headers.Origin)
  assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), { model: '', configured: false })

  const missingModel = await app.request('/api/chat', { method: 'POST', headers, body: '{}' })
  assert.equal(missingModel.status, 409)

  const invalidConfig = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model: 'unknown-provider-for-test/model', apiKey: 'fixture' }),
  })
  assert.equal(invalidConfig.status, 400)

  const model = 'openai/gpt-6.1-sol'
  const configured = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model, apiKey: 'fixture' }),
  })
  assert.deepEqual(await configured.json(), { model, configured: true })
  assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), { model, configured: true })

  const sameProvider = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model: 'openai/gpt-4o' }),
  })
  assert.deepEqual(await sameProvider.json(), { model: 'openai/gpt-4o', configured: true })

  const previousAnthropicKey = process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  try {
    const missingCredentials = await app.request('/api/assistant', {
      method: 'POST', headers, body: JSON.stringify({ model: 'anthropic/claude-3-5-sonnet' }),
    })
    assert.equal(missingCredentials.status, 400)
    assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), {
      model: 'openai/gpt-4o', configured: true,
    })
  } finally {
    if (previousAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = previousAnthropicKey
  }
})

test('Mastra streams a client tool call and reads its result on the next request', async () => {
  const toolInput = { action: 'listInstances' }
  const usage = {
    inputTokens: { total: 3, noCache: 3 },
    outputTokens: { total: 5, text: 5 },
  }
  let requestCount = 0
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      requestCount += 1
      if (requestCount === 1) {
        return { stream: simulateReadableStream({ chunks: [
          { type: 'tool-call', toolCallId: 'list-call', toolName: 'multiAwe', input: JSON.stringify(toolInput) },
          { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
        ] }) }
      }
      assert.ok(JSON.stringify(prompt).includes('B 正在运行'))
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start', id: 'response' },
        { type: 'text-delta', id: 'response', delta: 'B 正在运行。' },
        { type: 'text-end', id: 'response' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage },
      ] }) }
    },
  })
  const app = await createAssistantApp({ token, testModel: model })
  const configured = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model: 'openai/gpt-6.1-sol', apiKey: 'fixture' }),
  })
  assert.deepEqual(await configured.json(), { model: 'openai/gpt-6.1-sol', configured: true })
  const user = { id: 'user-1', role: 'user', parts: [{ type: 'text', text: '查看实例列表' }] }
  const request = (messages) => app.request('/api/chat', {
    method: 'POST', headers, body: JSON.stringify({ id: 'chat-1', trigger: 'submit-message', messages }),
  })

  const initial = await request([user])
  assert.equal(initial.status, 200, await initial.clone().text())
  assert.match(initial.headers.get('Content-Type'), /text\/event-stream/)
  const firstStream = await initial.text()
  assert.match(firstStream, /"type":"tool-input-available"[^\n]+"toolName":"multiAwe"/)
  assert.match(firstStream, /"toolCallId":"list-call"/)
  assert.doesNotMatch(firstStream, /"type":"tool-output-available"/)
  assert.equal(requestCount, 1)

  const continued = await request([user, {
    id: 'assistant-1', role: 'assistant', parts: [{
      type: 'tool-multiAwe',
      toolCallId: 'list-call',
      state: 'output-available',
      input: toolInput,
      output: { status: 'success', message: 'B 正在运行' },
    }],
  }])
  assert.equal(continued.status, 200, await continued.clone().text())
  assert.match(await continued.text(), /B 正在运行。/)
  assert.equal(requestCount, 2)
})
