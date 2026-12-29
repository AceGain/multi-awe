import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

const id = '11111111-1111-4111-8111-111111111111'

test('CLI approval identifies the target, rejects once and never submits a raw engine action', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(id => {
    window.cliPending = { command: 'instance remove', nonce: 'one', warningKey: 'cli.remove', args: { id }, target: { name: '测试 A', id, app: 'chatgpt', source: 'managed' } }
    window.emitDesktopEvent('cli-pending', null)
  }, id)
  const prompt = page.getByRole('alertdialog', { name: '确认外部命令' })
  await prompt.getByText('instance remove', { exact: true }).waitFor()
  await prompt.getByText('仅移除管理记录，保留实例资料。', { exact: true }).waitFor()
  await prompt.getByText('测试 A', { exact: true }).waitFor()
  assert.ok((await prompt.innerText()).includes(id))
  await prompt.getByRole('button', { name: '取消' }).click()
  assert.deepEqual(await page.evaluate(() => window.cliAnswer), { nonce: 'one', allow: false })
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'removeProfile')), false)
})

test('CLI import hands off to the existing password form without sending a password to the caller', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(() => window.emitDesktopEvent('cli-form', { kind: 'import', id: '' }))
  await page.locator('#migration-password').fill('test-local-only')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.cliAnswer), undefined)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'importInstance')), false)
})

test('CLI 发起的导出只在本机显示密码，确认答复和导出请求均不携带密码', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(id => {
    window.cliPending = { command: 'migration export', nonce: 'export', warningKey: 'cli.local', args: { id } }
    window.emitDesktopEvent('cli-pending')
  }, id)
  const prompt = page.getByRole('alertdialog', { name: '确认外部命令' })
  await prompt.getByText('将在本机打开迁移表单。密码仅在此窗口输入。').waitFor()
  await prompt.getByRole('button', { name: '允许一次' }).click()
  assert.deepEqual(await page.evaluate(() => window.testExports), [])
  await page.evaluate(id => window.emitDesktopEvent('cli-form', { kind: 'export', id }), id)
  await page.getByRole('dialog', { name: '导出实例' }).getByRole('button', { name: '加密导出' }).click()
  const success = page.getByRole('dialog', { name: '导出成功' })
  const password = await success.locator('#export-generated').innerText()
  assert.ok(password)
  assert.deepEqual(await page.evaluate(() => window.cliAnswer), { nonce: 'export', allow: true })
  const [submitted] = await page.evaluate(() => window.testExports)
  assert.equal(submitted.id, id)
  assert.equal('password' in submitted, false)
  assert.equal(await page.evaluate(() => window.testCopied), undefined)
  await success.getByRole('button', { name: '完成' }).click()
  await success.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(password => JSON.stringify([window.testRequests, localStorage, sessionStorage]).includes(password), password), false)
})
