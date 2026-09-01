import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { readUIMessageStream, simulateReadableStream } from 'ai'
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

test('lists OpenAI-compatible models with the matching profile key and does not follow redirects', async () => {
  const requests = []
  const server = createServer((request, response) => {
    requests.push({ url: request.url, method: request.method, authorization: request.headers.authorization })
    if (request.url === '/redirect/v1/models') {
      response.writeHead(302, { Location: '/target' })
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ data: [
      { id: 'team/text-model', name: 'Team Text' },
      { id: 'invalid model' },
      { id: 'team/text-model', name: 'Duplicate' },
      { id: 'local-model' },
    ] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const baseUrl = origin + '/gateway/v1'
  const profileId = randomUUID()
  const app = await createAssistantApp({ token, testModel: probeModel })
  const selection = { provider: 'custom', baseUrl, profileId }
  const post = (body, requestHeaders = headers) => app.request('/api/assistant/models', {
    method: 'POST', headers: requestHeaders, body: JSON.stringify(body),
  })
  try {
    const active = await app.request('/api/assistant', {
      method: 'POST', headers, body: JSON.stringify({ ...selection, model: 'local-model', apiKey: 'active-key' }),
    })
    assert.equal(active.status, 200, await active.clone().text())
    assert.equal((await post(selection, { 'Content-Type': 'application/json' })).status, 401)
    assert.equal((await post(selection, { ...headers, Origin: 'https://example.com' })).status, 403)
    assert.equal((await post({ provider: 'unsupported' })).status, 400)
    assert.equal(requests.length, 0)

    const listed = await post({ ...selection, baseUrl: baseUrl + '/', api: 'responses' })
    assert.equal(listed.status, 200, await listed.clone().text())
    assert.deepEqual(await listed.json(), { models: [{ id: 'team/text-model', label: 'Team Text' }, { id: 'local-model' }] })
    assert.deepEqual(requests[0], { url: '/gateway/v1/models', method: 'GET', authorization: 'Bearer active-key' })

    const differentProfile = await post({ ...selection, profileId: randomUUID() })
    assert.equal(differentProfile.status, 200)
    assert.equal(requests[1].authorization, undefined)

    const redirected = await post({ ...selection, baseUrl: origin + '/redirect/v1', apiKey: 'candidate-key' })
    assert.equal(redirected.status, 502)
    assert.deepEqual(await redirected.json(), { error: '无法连接供应商，请检查网络和 API 基础地址。' })
    assert.deepEqual(requests[2], { url: '/redirect/v1/models', method: 'GET', authorization: 'Bearer candidate-key' })
    assert.equal(requests.length, 3)
    assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), await active.json())
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('reports sanitized hints for provider catalog failures', async () => {
  const server = createServer((request, response) => {
    const [, status] = request.url.split('/')
    response.writeHead(Number(status), { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: 'private-upstream-detail' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const app = await createAssistantApp({ token, testModel: probeModel })
    for (const [status, hint] of [
      [401, /API 密钥和访问权限/],
      [403, /API 密钥和访问权限/],
      [404, /API 基础地址.+手动填写模型 ID/],
      [429, /请求或额度限制/],
      [503, /无法读取供应商的模型列表/],
    ]) {
      const result = await app.request('/api/assistant/models', {
        method: 'POST', headers, body: JSON.stringify({
          provider: 'custom', baseUrl: 'http://127.0.0.1:' + address.port + '/' + status, apiKey: 'catalog-key',
        }),
      })
      assert.equal(result.status, 502)
      const raw = await result.text()
      assert.match(JSON.parse(raw).error, hint)
      assert.doesNotMatch(raw, /private-upstream-detail|catalog-key/)
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('lists Anthropic Messages models with API-key headers and cursor pagination', async () => {
  const requests = []
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    requests.push({
      path: url.pathname, limit: url.searchParams.get('limit'), cursor: url.searchParams.get('after_id'),
      key: request.headers['x-api-key'], version: request.headers['anthropic-version'],
      authorization: request.headers.authorization,
    })
    const firstPage = !url.searchParams.has('after_id')
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(firstPage
      ? { data: [{ id: 'claude-first', display_name: 'Claude First' }], has_more: true, last_id: 'claude-first' }
      : { data: [{ id: 'claude-second', display_name: 'Claude Second' }], has_more: false, last_id: 'claude-second' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const app = await createAssistantApp({ token, testModel: probeModel })
    const result = await app.request('/api/assistant/models', {
      method: 'POST', headers, body: JSON.stringify({
        provider: 'custom-claude', api: 'anthropic-messages', baseUrl: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'catalog-key',
      }),
    })
    assert.equal(result.status, 200, await result.clone().text())
    assert.deepEqual(await result.json(), { models: [
      { id: 'claude-first', label: 'Claude First' },
      { id: 'claude-second', label: 'Claude Second' },
    ] })
    const request = { path: '/v1/models', limit: '100', key: 'catalog-key', version: '2023-06-01', authorization: undefined }
    assert.deepEqual(requests, [{ ...request, cursor: null }, { ...request, cursor: 'claude-first' }])
  } finally {
    await new Promise(resolve => server.close(resolve))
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
          { type: 'tool-call', toolCallId: 'list-call', toolName: 'multi_awe_query', input: JSON.stringify(toolInput) },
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
  assert.match(firstStream, /"type":"tool-input-available"[^\n]+"toolName":"multi_awe_query"/)
  assert.match(firstStream, /"toolCallId":"list-call"/)
  assert.doesNotMatch(firstStream, /"type":"tool-output-available"/)
  assert.equal(requestCount, 1)

  for (const toolName of ['multi_awe_query', 'multiAwe']) {
    const continued = await request([user, {
      id: 'assistant-1', role: 'assistant', parts: [{
        type: 'tool-' + toolName,
        toolCallId: 'list-call',
        state: 'output-available',
        input: toolInput,
        output: { status: 'success', message: 'B 正在运行' },
      }],
    }])
    assert.equal(continued.status, 200, await continued.clone().text())
    assert.match(await continued.text(), /B 正在运行。/)
  }
  assert.equal(requestCount, 3)
})

test('legacy chat reports invalid desktop arguments per call and still proposes valid siblings', async () => {
  const toolName = 'multi_awe_migration'
  const invalid = { action: 'exportInstance', target: 'B', scope: 'package' }
  const valid = { action: 'importInstance', scope: 'package', note: '', launchAfter: false }
  const badInput = JSON.stringify({ action: 'restoreConfig', target: 'invalid-target' })
  const goodInput = JSON.stringify({ ...valid, target: null, path: null })
  const calls = [
    { type: 'tool-call', toolCallId: 'bad-scope', toolName, input: JSON.stringify(invalid) },
    { type: 'tool-input-start', id: 'bad-field', toolName },
    { type: 'tool-input-delta', id: 'bad-field', delta: badInput },
    { type: 'tool-input-start', id: 'good-import', toolName },
    { type: 'tool-input-delta', id: 'good-import', delta: goodInput },
    { type: 'tool-input-end', id: 'bad-field' },
    { type: 'tool-call', toolCallId: 'bad-field', toolName, input: badInput },
    { type: 'tool-input-end', id: 'good-import' },
    { type: 'tool-call', toolCallId: 'good-import', toolName, input: goodInput },
    { type: 'finish', finishReason: { unified: 'tool-calls' },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
  ]
  const prompts = []
  const model = new MockLanguageModelV4({ doStream: async options => {
    prompts.push(options.prompt)
    return prompts.length === 1 ? { stream: simulateReadableStream({ chunks: calls }) } : probeModel.doStream(options)
  } })
  const app = await createAssistantApp({ token, testModel: model })
  const configured = await app.request('/api/assistant', {
    method: 'POST', headers, body: JSON.stringify({ model: 'openai/gpt-5', apiKey: 'fixture' }),
  })
  assert.equal(configured.status, 200)
  const user = { id: 'user', role: 'user', parts: [{ type: 'text', text: '处理迁移操作' }] }
  const chat = messages => app.request('/api/chat', { method: 'POST', headers, body: JSON.stringify({ messages }) })
  const response = await chat([user])
  assert.equal(response.status, 200)
  const stream = await response.text()
  assert.doesNotMatch(stream, /invalid-target/)
  const chunks = stream.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)))
  const deltas = chunks.filter(chunk => chunk.type === 'tool-input-delta')
  assert.deepEqual(deltas.map(chunk => [chunk.toolCallId, JSON.parse(chunk.inputTextDelta)]), [['good-import', valid]])
  const available = chunks.filter(chunk => chunk.type === 'tool-input-available')
  assert.deepEqual(available.map(chunk => [chunk.toolCallId, chunk.input]), [['good-import', valid]])
  const errors = chunks.filter(chunk => chunk.type === 'tool-input-error' || chunk.type === 'tool-output-error')
  assert.deepEqual(errors.map(chunk => chunk.toolCallId).sort(), ['bad-field', 'bad-scope'])
  for (const error of errors) assert.match(error.errorText, /桌面操作参数无效/)
  assert.ok(!chunks.some(chunk => chunk.type === 'tool-approval-request' || chunk.type === 'tool-output-available'))
  const messages = await Array.fromAsync(readUIMessageStream({ stream: ReadableStream.from(chunks), terminateOnError: true }))
  const message = messages.at(-1)
  assert.deepEqual(Object.fromEntries(message.parts.filter(part => part.type === 'tool-' + toolName)
    .map(part => [part.toolCallId, part.state])), { 'bad-scope': 'output-error', 'bad-field': 'output-error', 'good-import': 'input-available' })
  const parts = message.parts.map(part => part.toolCallId === 'good-import'
    ? { ...part, state: 'output-available', output: { status: 'ok', message: '已完成导入' } } : part)
  const continued = await chat([user, { ...message, parts }])
  assert.equal(continued.status, 200)
  assert.match(await continued.text(), /"delta":"OK"/)
  const results = prompts.at(-1).flatMap(message => message.role === 'tool' ? message.content : [])
  assert.deepEqual(results.map(result => result.toolCallId).sort(), ['bad-field', 'bad-scope', 'good-import'])
  for (const result of results) assert.match(JSON.stringify(result.output), result.toolCallId === 'good-import' ? /已完成导入/ : /桌面操作参数无效/)
})

test('saving a custom provider is local and testing it uses its OpenAI-compatible endpoint', async () => {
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
    const profile = { provider: 'custom', model: 'local-model', baseUrl }
    const configured = await app.request('/api/assistant', {
      method: 'POST', headers: customHeaders,
      body: JSON.stringify({ ...profile, apiKey: 'fixture' }),
    })
    assert.equal(configured.status, 200, await configured.clone().text())
    assert.deepEqual(await configured.json(), {
      model: 'custom/local-model', provider: 'custom', modelId: 'local-model', baseUrl, configured: true,
    })
    assert.deepEqual(requests, [])
    const probe = await app.request('/api/assistant/test', {
      method: 'POST', headers: customHeaders, body: JSON.stringify(profile),
    })
    assert.equal(probe.status, 200, await probe.clone().text())
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/v1/chat/completions')
    assert.equal(requests[0].authorization, 'Bearer fixture')
    assert.equal(requests[0].body.model, 'local-model')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('Responses probes send reasoning effort and leave the active configuration and key in place', async () => {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({ url: request.url, authorization: request.headers.authorization, body })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({
      id: 'resp-test',
      model: body.model,
      status: 'completed',
      output: [{ type: 'message', id: 'msg-test', role: 'assistant', content: [
        { type: 'output_text', text: 'OK', annotations: [] },
      ] }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const profileId = randomUUID()
  const settings = { profileId, provider: 'custom', model: 'gpt-6.1-sol', baseUrl, api: 'responses' }
  const app = await createAssistantApp({ token })
  const post = (path, body, requestHeaders = headers) => app.request(path, {
    method: 'POST', headers: requestHeaders, body: JSON.stringify(body),
  })
  try {
    const candidate = { ...settings, reasoningEffort: 'high', apiKey: 'candidate-key' }
    const denied = await post('/api/assistant/test', candidate, { 'Content-Type': 'application/json' })
    assert.equal(denied.status, 401)

    const save = await post('/api/assistant', { ...settings, maxOutputTokens: 64, reasoningEffort: 'low', apiKey: 'active-key' })
    assert.equal(save.status, 200, await save.clone().text())
    const active = await save.json()
    assert.equal(active.reasoningEffort, 'low')
    assert.deepEqual(requests, [])
    const activeProbe = await post('/api/assistant/test', { ...settings, maxOutputTokens: 64, reasoningEffort: 'low' })
    assert.equal(activeProbe.status, 200, await activeProbe.clone().text())
    assert.equal(requests[0].body.max_output_tokens, 64)
    assert.deepEqual(requests[0].body.reasoning, { effort: 'low' })

    const probe = await post('/api/assistant/test', candidate)
    assert.equal(probe.status, 200, await probe.clone().text())
    assert.deepEqual(await probe.json(), { ok: true })
    assert.deepEqual(await (await app.request('/api/assistant', { headers })).json(), active)
    assert.equal(requests[1].url, '/v1/responses')
    assert.equal(requests[1].authorization, 'Bearer candidate-key')
    assert.equal(requests[1].body.max_output_tokens, 128)
    assert.deepEqual(requests[1].body.reasoning, { effort: 'high' })
    assert.equal(requests[1].body.tools, undefined)

    const withActiveKey = await post('/api/assistant/test', settings)
    assert.equal(withActiveKey.status, 200, await withActiveKey.clone().text())
    assert.equal(requests[2].authorization, 'Bearer active-key')
    assert.equal(requests[2].body.reasoning, undefined)
    const unsupported = await post('/api/assistant/test', { ...candidate, model: 'gpt-4o' })
    assert.equal(unsupported.status, 400)
    assert.equal(requests.length, 3)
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

  const reasoning = await app.request('/api/assistant', {
    method: 'POST', headers: advancedHeaders, body: JSON.stringify({
      provider: 'openai', model: 'gpt-6.1-sol', api: 'responses', reasoningEffort: 'medium',
    }),
  })
  assert.equal(reasoning.status, 200, await reasoning.clone().text())
  const reasoningChat = await app.request('/api/chat', {
    method: 'POST', headers: advancedHeaders,
    body: JSON.stringify({ messages: [{ id: 'user', role: 'user', parts: [{ type: 'text', text: 'hello' }] }] }),
  })
  assert.equal(reasoningChat.status, 200)
  await reasoningChat.text()
  assert.deepEqual(observed.providerOptions.openai, { reasoningEffort: 'medium' })
})

test('testing a custom Anthropic provider uses the Messages endpoint', async () => {
  const modelId = 'claude-opus-4-8'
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
        model: modelId,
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
    const profile = {
      provider: 'custom-anthropic', model: modelId, baseUrl, api: 'anthropic-messages', reasoningEffort: 'medium',
    }
    const configured = await app.request('/api/assistant', {
      method: 'POST', headers: customHeaders,
      body: JSON.stringify({ ...profile, apiKey: 'fixture' }),
    })
    assert.equal(configured.status, 200, await configured.clone().text())
    assert.deepEqual(await configured.json(), {
      model: `custom-anthropic/${modelId}`, provider: 'custom-anthropic', modelId, baseUrl,
      api: 'anthropic-messages', reasoningEffort: 'medium', configured: true,
    })
    assert.deepEqual(requests, [])
    const probe = await app.request('/api/assistant/test', {
      method: 'POST', headers: customHeaders, body: JSON.stringify(profile),
    })
    assert.equal(probe.status, 200, await probe.clone().text())
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/v1/messages')
    assert.equal(requests[0].apiKey, 'fixture')
    assert.equal(requests[0].version, '2023-06-01')
    assert.equal(requests[0].body.model, modelId)
    assert.deepEqual(requests[0].body.thinking, { type: 'adaptive' })
    assert.deepEqual(requests[0].body.output_config, { effort: 'medium' })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
