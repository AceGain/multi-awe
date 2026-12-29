import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

const original = {
  id: '33333333-3333-4333-8333-333333333333', name: '原版账号', app: 'chatgpt',
  note: '', source: 'default', root: '', proxy: { mode: 'system', url: '' }, color: '#be185d', createdAt: '2026-12-01',
}
const source = { app: 'chatgpt', pending: false, hidden: false, issue: null, suggestions: [], root: null }
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function open(openWorkspace, options) {
  const page = await openWorkspace(options)
  page.setDefaultTimeout(6500)
  return page
}

test('upgrade review only attaches chosen sources and never starts them', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { sources: [{ ...source, pending: true }, { ...source, app: 'claude', pending: true }] })
  const dialog = page.getByRole('alertdialog', { name: '发现尚未接入的源实例' })
  await dialog.getByRole('checkbox', { name: 'Claude' }).click()
  await button(dialog, '接入所选应用').click()
  await dialog.waitFor({ state: 'detached' })
  await page.locator('[data-profile-id]').filter({ hasText: 'Claude Origin' }).waitFor()
  const requests = await page.evaluate(() => window.testRequests.filter(r => ['start', 'reviewSources', 'saveProfile'].includes(r.action)))
  assert.deepEqual(requests, [{ action: 'reviewSources', selected: ['claude'] }])
})

test('source detail hides instead of deleting, then restores from the editor with the same ID', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { path: '/instances/' + original.id, profiles: [original], sources: [source] })
  await button(page, '隐藏源实例').click()
  const confirmation = page.getByRole('alertdialog')
  await confirmation.getByText(/暂停登录维护/).waitFor()
  await button(confirmation, '隐藏源实例').click()
  await page.waitForURL('**/#/instances')
  await button(page, '新增').click()
  const dialog = page.getByRole('dialog', { name: '新增实例' })
  await dialog.getByRole('radio', { name: '源实例' }).click()
  await button(dialog, '显示源实例').click()
  await page.locator('[data-profile-id="' + original.id + '"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => ['setSourceVisible', 'removeProfile'].includes(r.action))), [
    { action: 'removeProfile', id: original.id },
    { action: 'setSourceVisible', app: original.app, visible: true },
  ])
})

test('旧本机环境链接定位到「实例」设置页，收起安装路径并保留源实例的确认、隐藏和重新接入操作', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { path: '/settings/environment', profiles: [original], sources: [source] })
  const apps = page.getByRole('region', { name: '应用检测' })
  const chatgpt = apps.locator('summary').filter({ hasText: 'ChatGPT' })
  await chatgpt.getByText('已接入', { exact: true }).waitFor()
  const path = apps.getByText('C:/fixture', { exact: true })
  assert.equal(await path.isVisible(), false)
  await chatgpt.locator('svg.lucide-chevron-down').waitFor()
  await chatgpt.press('Enter')
  await path.waitFor()
  await button(apps, '隐藏源实例').click()
  await button(page.getByRole('alertdialog'), '取消').click()
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'setSourceVisible')), false)
  await button(apps, '隐藏源实例').click()
  await button(page.getByRole('alertdialog'), '隐藏源实例').click()
  await chatgpt.getByText('已隐藏源实例').waitFor()
  await button(apps, '显示源实例').click()
  await chatgpt.getByText('已接入', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'setSourceVisible').map(r => r.visible)), [false, true])
})

test('unavailable app disables launch and allows validated folder repair through settings', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { profiles: [{ ...original, app: 'antigravity' }],
    sources: [{ ...source, app: 'antigravity', issue: 'invalidRoot', root: 'C:/old' }] })
  const card = page.locator('[data-profile-id]')
  await card.getByText('未检测到应用').waitFor()
  assert.ok(await button(card, '启动').isDisabled())
  await page.goto(new URL('/#/settings/environment', page.url()).href)
  await button(page, '定位安装目录').click()
  const dialog = page.getByRole('alertdialog')
  await dialog.getByText(/C:\/fixture\/chosen/).waitFor()
  await button(dialog, '确认切换').click()
  await page.getByText('指定目录 · C:/fixture/chosen').waitFor()
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'saveSettings')), false)
})

test('reopening from tray discovers again and an existing source links to details', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { profiles: [original], sources: [source] })
  await page.locator('[data-profile-id]').waitFor()
  await page.evaluate(() => window.emitDesktopEvent('manager-visible', true))
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'discoverSources').length === 2)
  await button(page, '新增').click()
  const dialog = page.getByRole('dialog', { name: '新增实例' })
  await dialog.getByRole('radio', { name: '源实例' }).click()
  await dialog.getByText('查看源实例', { exact: true }).click()
  await page.waitForURL('**/#/instances/' + original.id)
})

test('deferring upgrade does not opt in or suppress a source on refresh', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { sources: [{ ...source, pending: true }] })
  const dialog = page.getByRole('alertdialog', { name: '发现尚未接入的源实例' })
  await button(dialog, '稍后').click()
  await dialog.waitFor({ state: 'detached' })
  await page.evaluate(() => window.emitDesktopEvent('manager-visible', true))
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'discoverSources').length === 2)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => ['reviewSources', 'setSourceVisible'].includes(r.action))), false)
})

test('普通窗口激活只刷新运行信息，避免重复发现应用', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { profiles: [original], sources: [source] })
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'snapshot'))
  await page.evaluate(() => window.emitDesktopEvent('manager-visible', false))
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'snapshot').length === 2)
  assert.equal(await page.evaluate(() => window.testRequests.filter(r => r.action === 'discoverSources').length), 1)
})

test('missing Windows package gives recovery instructions without a raw executable picker', async ({ openWorkspace }) => {
  const page = await open(openWorkspace, { sources: [{ ...source, issue: 'registration' }] })
  await button(page, '新增').click()
  const dialog = page.getByRole('dialog', { name: '新增实例' })
  await dialog.getByRole('radio', { name: '源实例' }).click()
  await dialog.getByText(/无法查询 Windows 应用包注册信息/).waitFor()
  assert.equal(await button(dialog, '定位安装目录').count(), 0)
  assert.equal(await button(dialog, '保存实例').count(), 0)
  await button(dialog, '重新检测').click()
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'discoverSources').length === 2)
})
