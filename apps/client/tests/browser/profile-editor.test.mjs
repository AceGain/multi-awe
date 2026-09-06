import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'

function requests(page, action) {
  return page.evaluate(action => window.testRequests.filter(request => request.action === action), action)
}

async function openCreate(page) {
  await page.getByRole('button', { name: '新增', exact: true }).click()
  const editor = page.locator('dialog[open]')
  await editor.getByRole('textbox', { name: '实例名称' }).waitFor()
  return editor
}

async function openImport(page) {
  const editor = await openCreate(page)
  await editor.getByRole('radio', { name: '导入实例' }).click()
  return editor
}

test('new profile validates its proxy, guards pending saves, and starts after saving', async t => {
  const page = await openWorkspace(t, { holdSave: true })
  const editor = await openCreate(page)
  const name = editor.getByRole('textbox', { name: '实例名称' })
  assert.equal(await name.inputValue(), 'ChatGPT 3')
  assert.equal(await name.getAttribute('maxlength'), '40')
  await editor.getByRole('radio', { name: '源实例' }).click()
  assert.equal(await editor.getByRole('textbox', { name: '资料目录' }).count(), 0)
  await editor.getByRole('radio', { name: '历史实例' }).click()
  await editor.getByRole('button', { name: '选择资料目录' }).click()
  assert.equal(await editor.getByRole('textbox', { name: '资料目录' }).inputValue(), 'C:/fixture/chosen')

  await editor.getByRole('radio', { name: '手动指定' }).click()
  const proxy = editor.getByRole('textbox', { name: 'HTTP 代理地址' })
  await proxy.fill('invalid proxy')
  await editor.getByRole('button', { name: '保存实例' }).click()
  await editor.locator('form').getByText('手动代理须为无认证的 HTTP 地址', { exact: false }).waitFor()
  assert.deepEqual(await requests(page, 'saveProfile'), [])
  await proxy.fill('http://127.0.0.1:1234')
  await editor.getByRole('button', { name: '检查代理' }).click()
  await editor.locator('form').getByRole('status').filter({ hasText: '代理可用' }).waitFor()
  await name.fill('测试历史实例')

  await editor.getByRole('button', { name: '保存实例' }).click()
  await page.waitForFunction(() => typeof window.releaseProfileSave === 'function')
  await page.keyboard.press('Escape')
  assert.ok(await editor.isVisible())
  assert.ok(await editor.getByRole('button', { name: '保存中…' }).isDisabled())
  await page.evaluate(() => window.releaseProfileSave())
  await editor.waitFor({ state: 'detached' })
  const [save] = await requests(page, 'saveProfile')
  assert.equal(save.profile.name, '测试历史实例')
  assert.equal(save.profile.source, 'imported')
  assert.equal(save.profile.root, 'C:/fixture/chosen')
  assert.deepEqual(save.profile.proxy, { mode: 'manual', url: 'http://127.0.0.1:1234' })
  assert.equal((await requests(page, 'start')).length, 1)
})

test('editing locks the directory and cancelling discards changes', async t => {
  const page = await openWorkspace(t)
  await page.locator('[data-profile-id]').first().getByRole('button', { name: '编辑', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑实例' })
  assert.equal(await editor.getByRole('textbox', { name: '实例名称' }).inputValue(), '测试 A')
  assert.ok(await editor.getByRole('textbox', { name: '资料目录' }).isDisabled())
  assert.ok(await editor.getByRole('button', { name: '选择资料目录' }).isDisabled())
  assert.equal(await editor.getByRole('checkbox', { name: '保存后启动' }).count(), 0)
  await editor.getByRole('textbox', { name: '实例名称' }).fill('取消编辑')
  await editor.getByRole('button', { name: '取消' }).click()
  await editor.waitFor({ state: 'detached' })
  assert.deepEqual(await requests(page, 'saveProfile'), [])
})

test('directory and save failures stay visible inside the open editor and the draft can be retried', async t => {
  const page = await openWorkspace(t, {
    chooseDirectoryError: '目录选择失败',
    saveErrorOnce: '无法写入实例配置',
    viewport: { width: 720, height: 520 },
  })
  const editor = await openCreate(page)
  const name = editor.getByRole('textbox', { name: '实例名称' })
  const root = editor.getByRole('textbox', { name: '资料目录' })
  const alert = editor.locator('p[role="alert"]')
  await name.fill('重试后的实例')
  await root.fill('C:/fixture/typed')
  await editor.getByRole('button', { name: '选择资料目录' }).click()
  await alert.filter({ hasText: '目录选择失败' }).waitFor()
  assert.equal(await root.inputValue(), 'C:/fixture/typed')
  await editor.getByRole('checkbox', { name: '保存后启动' }).uncheck()
  await editor.getByRole('button', { name: '保存实例' }).click()
  await alert.filter({ hasText: '无法写入实例配置' }).waitFor()
  assert.equal(await name.inputValue(), '重试后的实例')
  assert.deepEqual(await requests(page, 'start'), [])
  await editor.getByRole('button', { name: '保存实例' }).click()
  await editor.waitFor({ state: 'detached' })
  const [first, second] = await requests(page, 'saveProfile')
  assert.equal(second.profile.name, '重试后的实例')
  assert.deepEqual(first.profile, second.profile)
  assert.deepEqual(await requests(page, 'start'), [])
})

test('import validates file, selection and password, and clears the password after failure', async t => {
  const page = await openWorkspace(t, {
    importError: '迁移包密码不正确',
    viewport: { width: 720, height: 520 },
  })
  const editor = await openImport(page)
  const submit = editor.getByRole('button', { name: '导入并创建实例' })
  const error = editor.locator('p[role="alert"]')
  await submit.click()
  await error.filter({ hasText: '请选择迁移包文件。' }).waitFor()
  await editor.getByRole('button', { name: '选择导入文件' }).click()
  await submit.click()
  await error.filter({ hasText: '请至少选择一种导入类型。' }).waitFor()
  await editor.getByRole('checkbox', { name: '实例资料' }).check()
  const password = editor.getByLabel('导入密码', { exact: true })
  await password.fill('short')
  await submit.click()
  await error.filter({ hasText: '迁移包密码须为 6 到 1024 个字符。' }).waitFor()
  assert.deepEqual(await requests(page, 'importInstance'), [])
  await password.fill('test-input')
  await submit.click()
  await error.filter({ hasText: '迁移包密码不正确' }).waitFor()
  assert.equal(await password.inputValue(), '')
  const [request] = await requests(page, 'importInstance')
  assert.equal(request.scope, 'package')
  assert.equal(request.path, 'C:/fixture/test.mawemig')
  assert.deepEqual(await requests(page, 'start'), [])
})

test('login-only import opens the instance details and honors the start preference', async t => {
  const page = await openWorkspace(t)
  const editor = await openImport(page)
  await editor.getByRole('textbox', { name: '实例名称' }).fill('登录迁移测试')
  await editor.getByRole('checkbox', { name: '登录状态' }).check()
  await editor.getByRole('textbox', { name: '资料包', exact: true }).fill(' C:/fixture/transfer.mawemig ')
  await editor.getByLabel('导入密码', { exact: true }).fill('test-input')
  await editor.getByRole('checkbox', { name: '保存后启动' }).uncheck()
  await editor.getByRole('button', { name: '导入并创建实例' }).click()
  await page.waitForFunction(() => !document.querySelector('dialog[open]') || document.querySelector('dialog[open] p[role="alert"]'))
  assert.deepEqual(await editor.locator('p[role="alert"]').allTextContents(), [])
  await editor.waitFor({ state: 'detached' })
  await page.waitForURL(/#\/instances\/[0-9a-f-]+$/)
  const [request] = await requests(page, 'importInstance')
  assert.equal(request.scope, 'login')
  assert.equal(request.name, '登录迁移测试')
  assert.equal(request.path, 'C:/fixture/transfer.mawemig')
  assert.deepEqual(await requests(page, 'start'), [])
})

test('a failed automatic start still opens the imported instance and explains the failure', async t => {
  const page = await openWorkspace(t, { startError: '启动不可用' })
  const editor = await openImport(page)
  await editor.getByRole('checkbox', { name: '实例资料' }).check()
  await editor.getByRole('button', { name: '选择导入文件' }).click()
  await editor.getByLabel('导入密码', { exact: true }).fill('test-input')
  await editor.getByRole('button', { name: '导入并创建实例' }).click()
  await page.waitForFunction(() => !document.querySelector('dialog[open]') || document.querySelector('dialog[open] p[role="alert"]'))
  assert.deepEqual(await editor.locator('p[role="alert"]').allTextContents(), [])
  await page.waitForURL(/#\/instances\/[0-9a-f-]+$/)
  const id = new URL(page.url()).hash.split('/').at(-1)
  const [start] = await requests(page, 'start')
  assert.equal(start.id, id)
  await page.getByText('实例已导入，启动请求失败', { exact: true }).first().waitFor()
})
