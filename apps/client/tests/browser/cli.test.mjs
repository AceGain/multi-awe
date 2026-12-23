import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

const id = '11111111-1111-4111-8111-111111111111'

test('CLI approval identifies the target, rejects once and never submits a raw engine action', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(id => {
    window.cliPending = { command: 'instance remove', nonce: 'one', args: { id }, target: { name: '测试 A', id, app: 'chatgpt', source: 'managed' } }
    window.emitDesktopEvent('cli-pending', null)
  }, id)
  const prompt = page.getByRole('alertdialog', { name: '确认外部命令' })
  await prompt.getByText('instance remove', { exact: true }).waitFor()
  await prompt.getByText('测试 A', { exact: true }).waitFor()
  assert.ok((await prompt.innerText()).includes(id))
  await prompt.getByRole('button', { name: '取消' }).click()
  assert.deepEqual(await page.evaluate(() => window.cliAnswer), { nonce: 'one', allow: false })
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'removeProfile')), false)
})

test('CLI import hands off to the existing password form without sending a password to the caller', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(() => window.emitDesktopEvent('cli-form', { command: 'migration import', id: '' }))
  await page.locator('#migration-password').fill('test-local-only')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.cliAnswer), undefined)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'importInstance')), false)
})
