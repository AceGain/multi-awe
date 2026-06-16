import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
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
  assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), {
    model: '', provider: '', modelId: '', configured: false,
  })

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
  assert.deepEqual(await configured.json(), {
    model, provider: 'openai', modelId: 'gpt-6.1-sol', configured: true,
  })
  assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), {
    model, provider: 'openai', modelId: 'gpt-6.1-sol', configured: true,
  })

  const sameProvider = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model: 'openai/gpt-4o' }),
  })
  assert.deepEqual(await sameProvider.json(), {
    model: 'openai/gpt-4o', provider: 'openai', modelId: 'gpt-4o', configured: true,
  })

  const profileId = randomUUID()
  const advanced = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({
      profileId, profileName: '本地配置', provider: 'openai', model: 'gpt-4o', apiKey: 'fixture',
      temperature: 0.3, maxOutputTokens: 2048, topP: 0.8, topK: 20,
      presencePenalty: 0.1, frequencyPenalty: 0.2, stopSequences: ['END'], seed: 7,
      timeoutMs: 30_000, maxSteps: 12, maxRetries: 3,
    }),
  })
  const advancedConfig = await advanced.json()
  assert.deepEqual(advancedConfig, {
    model: 'openai/gpt-4o', provider: 'openai', modelId: 'gpt-4o', profileId, profileName: '本地配置',
    temperature: 0.3, maxOutputTokens: 2048, topP: 0.8, topK: 20,
    presencePenalty: 0.1, frequencyPenalty: 0.2, stopSequences: ['END'], seed: 7,
    timeoutMs: 30_000, maxSteps: 12, maxRetries: 3, configured: true,
  })

  const previousAnthropicKey = process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_API_KEY
  try {
    const missingCredentials = await app.request('/api/assistant', {
      method: 'POST', headers, body: JSON.stringify({ model: 'anthropic/claude-3-5-sonnet' }),
    })
    assert.equal(missingCredentials.status, 400)
    assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), advancedConfig)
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
  assert.deepEqual(await configured.json(), {
    model: 'openai/gpt-6.1-sol', provider: 'openai', modelId: 'gpt-6.1-sol', configured: true,
  })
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

test('custom providers use the configured OpenAI-compatible endpoint', async () => {
  const requests = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) })
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'chatcmpl-multi-awe-test',
        object: 'chat.completion',
        created: 0,
        model: 'local-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const customToken = randomUUID()
  const customHeaders = { ...headers, Authorization: `Bearer ${customToken}` }
  try {
    const app = await createAssistantApp({ token: customToken })
    const configured = await app.request('/api/assistant', {
      method: 'POST', headers: customHeaders,
      body: JSON.stringify({ provider: 'custom', model: 'local-model', baseUrl, apiKey: 'fixture' }),
    })
    assert.equal(configured.status, 200, await configured.clone().text())
    assert.deepEqual(await configured.json(), {
      model: 'custom/local-model', provider: 'custom', modelId: 'local-model', baseUrl, configured: true,
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/v1/chat/completions')
    assert.equal(requests[0].authorization, 'Bearer fixture')
    assert.equal(requests[0].body.model, 'local-model')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('advanced model settings reach the chat model', async () => {
  let observed
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      observed = options
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start', id: 'advanced' },
        { type: 'text-delta', id: 'advanced', delta: 'OK' },
        { type: 'text-end', id: 'advanced' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage: {
          inputTokens: { total: 1, noCache: 1 },
          outputTokens: { total: 1, text: 1 },
        } },
      ] }) }
    },
  })
  const advancedToken = randomUUID()
  const advancedHeaders = { ...headers, Authorization: `Bearer ${advancedToken}` }
  const app = await createAssistantApp({ token: advancedToken, testModel: model })
  const configured = await app.request('/api/assistant', {
    method: 'POST', headers: advancedHeaders, body: JSON.stringify({
      provider: 'openai', model: 'gpt-4o', apiKey: 'fixture', temperature: 0.4,
      maxOutputTokens: 321, topP: 0.7, topK: 9, presencePenalty: 0.2,
      frequencyPenalty: 0.1, stopSequences: ['DONE'], seed: 12,
      timeoutMs: 25_000, maxSteps: 9, maxRetries: 4,
    }),
  })
  assert.equal(configured.status, 200, await configured.clone().text())
  const response = await app.request('/api/chat', {
    method: 'POST', headers: advancedHeaders,
    body: JSON.stringify({ messages: [{ id: 'user', role: 'user', parts: [{ type: 'text', text: 'hello' }] }] }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  await response.text()
  assert.equal(observed.temperature, 0.4)
  assert.equal(observed.maxOutputTokens, 321)
  assert.equal(observed.topP, 0.7)
  assert.equal(observed.topK, 9)
  assert.equal(observed.presencePenalty, 0.2)
  assert.equal(observed.frequencyPenalty, 0.1)
  assert.deepEqual(observed.stopSequences, ['DONE'])
  assert.equal(observed.seed, 12)
})

test('custom providers use the Anthropic Messages endpoint', async () => {
  const requests = []
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      requests.push({ url: request.url, apiKey: request.headers['x-api-key'], version: request.headers['anthropic-version'], body: JSON.parse(body) })
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'msg-multi-awe-test',
        type: 'message',
        role: 'assistant',
        model: 'claude-test',
        content: [{ type: 'text', text: 'OK' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const customToken = randomUUID()
  const customHeaders = { ...headers, Authorization: `Bearer ${customToken}` }
  try {
    const app = await createAssistantApp({ token: customToken })
    const configured = await app.request('/api/assistant', {
      method: 'POST', headers: customHeaders,
      body: JSON.stringify({ provider: 'custom-anthropic', model: 'claude-test', baseUrl, api: 'anthropic-messages', apiKey: 'fixture' }),
    })
    assert.equal(configured.status, 200, await configured.clone().text())
    assert.deepEqual(await configured.json(), {
      model: 'custom-anthropic/claude-test', provider: 'custom-anthropic', modelId: 'claude-test', baseUrl,
      api: 'anthropic-messages', configured: true,
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/v1/messages')
    assert.equal(requests[0].apiKey, 'fixture')
    assert.equal(requests[0].version, '2023-06-01')
    assert.equal(requests[0].body.model, 'claude-test')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
