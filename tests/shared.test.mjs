import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, parsePreferences, parseProfileInput } from '../packages/shared/src/schemas/index.ts'
import { formatRate, formatUptime } from '../packages/shared/src/format.ts'
import { assistantToolInputSchema } from '../packages/shared/src/assistant.ts'

test('I/O rates distinguish idle, unavailable and byte units', () => {
  assert.equal(formatRate(0), '0 B/s')
  assert.equal(formatRate(512), '512 B/s')
  assert.equal(formatRate(1536), '1.5 KB/s')
  assert.equal(formatRate(1024 ** 2), '1.00 MB/s')
  assert.equal(formatRate(1024 ** 3), '1.00 GB/s')
  for (const value of [null, undefined, NaN, Infinity, -1]) assert.equal(formatRate(value), '—')
})

test('language preferences default to simplified Chinese and localize durations', () => {
  assert.equal(parsePreferences({}).locale, 'zh-CN')
  assert.equal(parsePreferences({ locale: 'zh-TW' }).locale, 'zh-TW')
  assert.throws(() => parsePreferences({ locale: 'fr-FR' }))
  const start = '2026-01-01T00:00:00Z'
  const sampled = '2026-01-01T01:02:00Z'
  assert.equal(formatUptime(start, sampled, 'en-US'), '1 hour 2 minutes')
  assert.match(formatUptime(start, sampled, 'zh-TW'), /小時.*分鐘/u)
})

const input = {
  app: 'chatgpt',
  name: ' B ',
  note: '',
  color: '#be185d',
  source: 'managed',
  root: '',
  proxy: { mode: 'direct', url: '' },
}
test('profile names normalize and invalid colors are rejected', () => {
  assert.equal(parseProfileInput(input).name, 'B')
  assert.throws(() => parseProfileInput({ ...input, name: '  ' }))
  assert.throws(() => parseProfileInput({ ...input, color: '#fff' }))
})
test('manual proxies reject credentials, unsupported protocols, paths and invalid URLs', () => {
  for (const url of [
    'http://user:secret@localhost:7890',
    'socks5://localhost:7890',
    'http://localhost:7890/path',
    'bad',
  ]) {
    assert.throws(() => parseProfileInput({ ...input, proxy: { mode: 'manual', url } }))
  }
  assert.equal(
    parseProfileInput({ ...input, proxy: { mode: 'manual', url: 'http://127.0.0.1:7890' } }).proxy.mode,
    'manual',
  )
})
test('unknown config versions and duplicate identities are rejected', () => {
  const profile = { ...input, id: '7d70c706-8b06-4005-8779-27db1e19bb28', createdAt: '2026-11-13T00:00:00Z' }
  const config = {
    version: 1,
    revision: 1,
    profiles: [profile],
    settings: {
      defaultRoot: 'C:\\Profiles',
      defaultProxy: input.proxy,
      theme: 'auto',
      closeBehavior: 'tray',
    },
  }
  assert.throws(() => parseConfig({ ...config, version: 2 }))
  assert.throws(() => parseConfig({ ...config, profiles: [profile, profile] }))
})

test('application types are validated and legacy profiles default to ChatGPT', () => {
  assert.equal(parseProfileInput({ ...input, app: 'antigravity' }).app, 'antigravity')
  assert.equal(parseProfileInput({ ...input, app: 'claude' }).app, 'claude')
  assert.throws(() => parseProfileInput({ ...input, app: 'opencode' }))
  assert.throws(() => parseProfileInput({ ...input, app: 'other' }))
  const { app, ...legacy } = input
  const config = parseConfig({
    version: 1, revision: 0,
    profiles: [{ ...legacy, id: '7d70c706-8b06-4005-8779-27db1e19bb28', createdAt: '' }],
    settings: { defaultRoot: 'C:\\Profiles', defaultProxy: input.proxy, theme: 'auto', closeBehavior: 'tray' },
  })
  assert.equal(config.profiles[0].app, 'chatgpt')
  assert.equal(config.settings.locale, 'zh-CN')
})

test('assistant tools use named actions and keep migration passwords in the local form', async () => {
  const { validate } = assistantToolInputSchema['~standard']
  const valid = await validate({
    action: 'exportInstance', target: 'B',
    values: { scope: 'login', password: 'fixture-password', confirmPassword: 'fixture-password' },
  })
  assert.deepEqual(valid.value, { action: 'exportInstance', target: 'B', values: { scope: 'login' } })
  const invalid = await validate({ action: 'engine_request', values: { command: 'arbitrary' } })
  assert.ok(invalid.issues?.length)
})
