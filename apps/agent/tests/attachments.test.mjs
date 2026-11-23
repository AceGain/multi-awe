import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { createAssistantApp } from '../src/app.ts'
import { createAttachmentStore, isAttachmentRoute } from '../src/attachments.ts'

const model = { model: 'openai/gpt-4o', modelId: 'gpt-4o', provider: 'openai', api: 'responses' }

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'multi-awe-attachments-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = createAttachmentStore(directory)
  const session = randomUUID()
  const upload = (name, body) => store.routes.request('/' + session + '?' + new URLSearchParams({ name }), {
    method: 'POST', body,
  })
  return { directory, store, session, upload }
}

test('an uploaded attachment survives restart, resolves only in its session and is removed on reset', async t => {
  const { directory, store, session, upload } = await fixture(t)
  const name = '问题日志.md'
  const contents = '你好，MultiAWE'
  const response = await upload(name, contents)
  assert.equal(response.status, 201)
  const attachment = await response.json()
  assert.deepEqual(attachment, { id: attachment.id, name, mediaType: 'text/markdown', size: Buffer.byteLength(contents) })
  const reopened = createAttachmentStore(directory)
  assert.deepEqual(await reopened.resolveFiles(session, [attachment.id], model), [
    { data: contents, mediaType: 'text/markdown', filename: name },
  ])
  const get = (sid) => reopened.routes.request(`/${sid}/${attachment.id}`)
  assert.equal(await (await get(session)).text(), contents)
  assert.equal((await get(randomUUID())).status, 404)
  assert.equal((await store.routes.request('/' + session, { method: 'DELETE' })).status, 204)
  assert.equal((await get(session)).status, 404)
})

test('uploads reject excessive sizes, mismatched types and non-UTF-8 text', async t => {
  const { store, session, upload } = await fixture(t)
  assert.equal((await upload('../data.txt', 'test')).status, 400)
  assert.equal((await upload('bad.txt', Buffer.from([0xfe]))).status, 415)
  assert.equal((await upload('fake.png', 'plain text')).status, 415)
  assert.equal((await upload('large.txt', Buffer.alloc(1024 * 1024 + 1))).status, 400)
  assert.equal((await upload('large.png', Buffer.alloc(8 * 1024 * 1024 + 1))).status, 413)
  await assert.rejects(store.resolveFiles(session, Array.from({ length: 5 }, () => randomUUID()), model), { status: 400 })
  assert.equal(isAttachmentRoute('/api/assistant/attachments/' + session, 'POST'), true)
  assert.equal(isAttachmentRoute('/api/assistant/attachments/' + session + '/anything', 'GET'), false)
})

test('binary attachments are resolved as inline data, subject to the selected model and protocol', async t => {
  const { store, session, upload } = await fixture(t)
  const pdf = Buffer.from('%PDF-1.7\n')
  const response = await upload('proof.pdf', pdf)
  assert.equal(response.status, 201)
  const { id } = await response.json()
  assert.deepEqual(await store.resolveFiles(session, [id], model), [
    { data: 'data:application/pdf;base64,' + pdf.toString('base64'), mediaType: 'application/pdf', filename: 'proof.pdf' },
  ])
  await assert.rejects(store.resolveFiles(session, [id], { ...model, api: 'chat' }), { status: 422 })
  await assert.rejects(store.resolveFiles(session, [id, id], model), { status: 400 })
  const deleted = await store.routes.request(`/${session}/${id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 204)
  await assert.rejects(store.resolveFiles(session, [id], model), { status: 404 })
})

test('the authenticated turn route sends an attachment-only message to the model', async t => {
  const { directory, session } = await fixture(t)
  let prompt
  const mock = new MockLanguageModelV4({
    doStream: async options => {
      prompt = options.prompt
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: 'OK' }, { type: 'text-end', id: '1' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
      ] }) }
    },
  })
  const token = randomUUID()
  const app = await createAssistantApp({ token, testModel: mock, attachmentRoot: directory })
  const headers = { Authorization: `Bearer ${token}`, Origin: 'http://tauri.localhost' }
  const json = (path, body) => app.request(path, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const path = `/api/assistant/attachments/${session}?name=readme.txt`
  assert.equal((await app.request(path, { method: 'POST', body: 'text' })).status, 401)
  assert.equal((await json('/api/assistant', { model: model.model, apiKey: 'fixture' })).status, 200)
  const response = await app.request(path, { method: 'POST', headers, body: 'attachment-only sentinel' })
  assert.equal(response.status, 201)
  const { id } = await response.json()
  const pdf = await app.request(`/api/assistant/attachments/${session}?name=proof.pdf`, {
    method: 'POST', headers, body: '%PDF-1.7\n',
  })
  assert.equal(pdf.status, 201)
  const pdfId = (await pdf.json()).id
  const turn = await json('/api/assistant/turn', { sessionId: session, requestId: randomUUID(), input: {
    type: 'message', text: '', attachmentIds: [id, pdfId],
  } })
  assert.equal(turn.status, 200)
  const events = await turn.text()
  assert.match(events, /"type":"done"/, events)
  assert.match(JSON.stringify(prompt), /attachment-only sentinel/)
  assert.ok(prompt.some(message => message.role === 'user'
    && message.content.some(part => part.type === 'file' && part.mediaType === 'application/pdf')))
})
