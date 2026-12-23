import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

const a = '11111111-1111-4111-8111-111111111111'
const b = '22222222-2222-4222-8222-222222222222'

test('方向键和拖拽排序各保存一次，方向键操作后保留焦点', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const list = page.getByRole('list', { name: '实例', exact: true })
  const handle = list.getByRole('button', { name: '调整 测试 A 的顺序' })
  await handle.focus()
  await handle.press('ArrowDown')
  await list.locator(`:scope > [data-profile-id="${b}"]:first-child`).waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('[data-drag-handle]'))
  assert.ok(await handle.evaluate(node => document.activeElement === node))

  const from = await handle.boundingBox()
  const target = await list.locator(`[data-profile-id="${b}"]`).boundingBox()
  const x = from.x + from.width / 2
  const y = from.y + from.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    await page.mouse.move(x - 10, y - 10, { steps: 5 })
    await page.locator('.sortable-fallback').waitFor({ state: 'attached' })
    await page.mouse.move(x, target.y + 4, { steps: 25 })
    await list.locator(`:scope > [data-profile-id="${a}"]:first-child`).waitFor()
  } finally {
    await page.mouse.up()
  }

  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'reorderProfiles').length >= 2)
  const orders = await page.evaluate(() => window.testRequests.filter(r => r.action === 'reorderProfiles').map(r => r.ids))
  assert.deepEqual(orders, [[b, a], [a, b]])
  assert.deepEqual(await list.getByRole('listitem').evaluateAll(items => items.map(item => item.dataset.profileId)), [a, b])
})

test('排序保存失败时恢复原顺序，并可重新排序', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const list = page.getByRole('list', { name: '实例', exact: true })
  const handle = list.getByRole('button', { name: '调整 测试 A 的顺序' })
  await handle.waitFor()
  await page.evaluate(() => {
    const native = window.__TAURI_INTERNALS__
    const invoke = native.invoke.bind(native)
    native.invoke = (command, args) => {
      if (command !== 'engine_request' || args.request?.action !== 'reorderProfiles') return invoke(command, args)
      native.invoke = invoke
      return new Promise((_, reject) => { window.failReorder = () => reject({ message: '保存顺序失败' }) })
    }
  })
  await handle.press('ArrowDown')
  await list.locator(`:scope > [data-profile-id="${b}"]:first-child`).waitFor()
  assert.equal(await list.getAttribute('aria-busy'), 'true')
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: '搜索', exact: true })
  const options = palette.getByRole('option', { name: /^测试 [AB]$/ })
  await options.first().waitFor()
  assert.deepEqual(await options.allTextContents(), ['测试 B', '测试 A'])
  await page.evaluate(() => window.failReorder())
  await options.first().filter({ hasText: '测试 A' }).waitFor()
  await page.keyboard.press('Escape')
  await list.locator(`:scope > [data-profile-id="${a}"]:first-child`).waitFor()
  await handle.press('ArrowDown')
  await list.locator(`:scope > [data-profile-id="${b}"]:first-child`).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'reorderProfiles').map(r => r.ids)), [[b, a]])
})

test('停止后台实例前必须确认，取消操作不发送请求', async ({ openWorkspace }) => {
  const page = await openWorkspace({ runtimes: [{ id: a, state: 'running', visible: false }] })
  const row = page.locator(`[data-profile-id="${a}"]`)
  await row.getByText('后台运行', { exact: true }).waitFor()
  const stop = row.getByRole('button', { name: '停止', exact: true })
  const dialog = page.getByRole('alertdialog', { name: '停止 测试 A？' })
  await stop.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'stop')), false)
  await stop.click()
  await dialog.getByRole('button', { name: '确认停止' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'stop'))
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'stop')), [{ action: 'stop', id: a }])
})

test('窄窗口中可按 Escape 取消选择已有资料，再打开编辑器时预填名称和目录', async ({ openWorkspace }) => {
  const page = await openWorkspace({ viewport: { width: 720, height: 520 } })
  const select = page.getByRole('button', { name: '接入已有资料', exact: true })
  await select.click()
  const dialog = page.getByRole('alertdialog', { name: '接入已有资料' })
  const cancel = dialog.getByRole('button', { name: '取消' })
  await cancel.waitFor()
  assert.ok(await cancel.evaluate(node => document.activeElement === node))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  await select.click()
  await dialog.getByRole('button', { name: '接入 历史 C' }).click()
  const name = page.getByRole('textbox', { name: '实例名称' })
  await name.waitFor()
  assert.equal(await name.inputValue(), '历史 C')
  assert.equal(await page.getByRole('textbox', { name: '资料目录' }).inputValue(), 'C:/fixture/history')
})
