import assert from 'node:assert/strict'
import { test } from './workspace.mjs'
import { assertFieldLayout } from './field-layout.mjs'

const id = '11111111-1111-4111-8111-111111111111'
const path = '/instances/' + id

test('配置移除实例后，旧采样不再显示该实例的外观修复操作', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, runtimes: [{
    id, state: 'stopped', appearanceOwned: true, appearanceError: '窗口外观设置失败',
  }] })
  const retry = page.getByRole('button', { name: '重新应用外观' })
  await retry.waitFor()
  await page.evaluate(async id => {
    const ipc = window.__TAURI_INTERNALS__
    const request = args => ipc.invoke('engine_request', { request: args })
    const { config } = await request({ action: 'bootstrap' })
    await request({ action: 'saveSettings', settings: { ...config.settings, theme: 'dark' } })
    const previous = await request({ action: 'snapshot' })
    await request({ action: 'removeProfile', id })
    // This delayed event reloads the latest config, where the instance has since been removed.
    window.testRuntime(previous)
  }, id)
  await page.getByRole('heading', { name: '实例不存在' }).waitFor()
  await retry.waitFor({ state: 'hidden', timeout: 3000 })
})

test('关闭再打开快捷方式弹窗会保留正在创建的状态', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  const trigger = page.getByRole('button', { name: '快捷方式', exact: true })
  await trigger.click()
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__
    const invoke = ipc.invoke.bind(ipc)
    ipc.invoke = async (command, args) => {
      if (command === 'engine_request' && args.request.action === 'shortcut') {
        await new Promise(resolve => { window.completeShortcut = resolve })
      }
      return invoke(command, args)
    }
  })
  const dialog = page.getByRole('dialog', { name: '创建桌面快捷方式' })
  await dialog.getByRole('button', { name: '创建快捷方式' }).click()
  await page.waitForFunction(() => typeof window.completeShortcut === 'function')
  await dialog.getByRole('button', { name: '取消' }).click()
  await trigger.click()
  assert.ok(await dialog.getByRole('button', { name: '创建中…' }).isDisabled({ timeout: 3000 }))
  await page.evaluate(() => window.completeShortcut())
  await dialog.getByRole('button', { name: '创建快捷方式' }).waitFor()
  assert.equal(await page.evaluate(() => window.testRequests.filter(r => r.action === 'shortcut').length), 1)
})

test('进程树默认展示两级，可逐级展开，折叠和刷新后仍汇总全部用量', async ({ openWorkspace }) => {
  const main = {
    pid: 450, parentPid: 1, role: 'main', profileId: id, name: 'ChatGPT.exe',
    createdAt: '2026-01-20T15:00:00Z', visible: true, cpuSeconds: 10, cpu: 5, memory: 1048576,
  }
  const child = { ...main, pid: 451, parentPid: 450, role: 'child', name: '子进程.exe', cpu: 1.5 }
  const grandchild = { ...child, pid: 453, parentPid: child.pid, name: '三级进程.exe', cpu: 2 }
  const leaf = { ...child, pid: 454, parentPid: grandchild.pid, name: '四级进程.exe', cpu: 1 }
  const processes = [main, child, grandchild, leaf]
  const helper = { ...main, pid: 452, parentPid: 450, role: 'helper', name: '辅助进程.exe' }
  const page = await openWorkspace({ path, processes: [...processes, helper] })
  const table = page.getByRole('table', { name: '实例进程' })
  await table.getByText(child.name, { exact: true }).waitFor()
  assert.equal(await table.getByText(helper.name).count(), 0)
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['名称', 'PID', 'CPU', '内存'])
  assert.equal(await page.getByRole('button', { name: /采样/ }).count(), 0)
  const total = page.locator('dl[aria-label="资源状态"]')
  assert.match(await total.innerText(), /9\.5%/)
  const row = process => table.getByRole('row').filter({ has: page.getByText(process.name, { exact: true }) })
  assert.equal(await row(grandchild).count(), 0)
  await row(child).getByRole('button', { name: '展开子进程' }).press('Enter')
  await row(grandchild).waitFor()
  assert.equal(await row(leaf).count(), 0)
  await row(grandchild).getByRole('button', { name: '展开子进程' }).click()
  await row(leaf).waitFor()
  await row(main).getByRole('button', { name: '折叠子进程' }).press('Enter')
  await table.getByText(child.name).waitFor({ state: 'hidden' })
  assert.match(await total.innerText(), /9\.5%/)
  await table.getByRole('button', { name: '展开子进程' }).press('Enter')
  await row(leaf).waitFor()
  const replacement = { ...child, createdAt: '2026-01-20T15:05:00Z' }
  await page.evaluate(processes => window.testRuntime({ processes }), [main, replacement, grandchild, leaf])
  await row(child).getByRole('button', { name: '展开子进程' }).waitFor()
  assert.equal(await row(grandchild).count(), 0)
  await page.evaluate(() => window.testRuntime({ processes: [] }))
  await table.getByText('暂无已识别进程').waitFor()
  assert.match(await total.innerText(), /应用进程\s+0/)
})

test('同名快捷方式须明确替换，改名或取消不会覆盖', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, shortcutExists: true })
  const trigger = page.getByRole('button', { name: '快捷方式', exact: true })
  const dialog = page.getByRole('dialog', { name: '创建桌面快捷方式' })
  const field = dialog.getByRole('textbox', { name: '快捷方式名称' })
  const create = dialog.getByRole('button', { name: '创建快捷方式', exact: true })
  const replace = dialog.getByRole('button', { name: '确认替换同名快捷方式', exact: true })
  await trigger.click()
  assert.equal(await field.inputValue(), '测试 A')
  assert.equal(await field.getAttribute('maxlength'), '80')
  await create.click()
  await replace.waitFor()
  assert.match(await dialog.getByRole('alert', { name: '快捷方式错误' }).innerText(), /快捷方式已存在/)
  await field.fill('新名称')
  await create.waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await trigger.click()
  await create.click()
  await replace.click()
  await dialog.waitFor({ state: 'hidden' })
  const requests = await page.evaluate(() => window.testRequests.filter(request => request.action === 'shortcut'))
  assert.deepEqual(requests.map(request => [request.id, request.name, request.replace]), [
    [id, '测试 A', false], [id, '测试 A', false], [id, '测试 A', true],
  ])
})

test('快捷方式创建失败时在弹窗内给出原因并允许改名', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, shortcutError: '名称无效' })
  await page.getByRole('button', { name: '快捷方式', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '创建桌面快捷方式' })
  await dialog.getByRole('button', { name: '创建快捷方式' }).click()
  assert.match(await dialog.getByRole('alert', { name: '快捷方式错误' }).innerText(), /名称无效/)
  assert.equal(await dialog.getByRole('button', { name: '确认替换同名快捷方式' }).count(), 0)
  await dialog.getByRole('textbox', { name: '快捷方式名称' }).fill('另一个名称')
  await dialog.getByRole('alert', { name: '快捷方式错误' }).waitFor({ state: 'hidden' })
  assert.equal(await dialog.getByRole('button', { name: '创建快捷方式' }).isEnabled(), true)
})

test('只在确认后移除该实例，并返回列表', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  const trigger = page.getByRole('button', { name: '移除', exact: true })
  const dialog = page.getByRole('alertdialog', { name: '移除 测试 A 的管理记录？' })
  await trigger.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.testRequests.some(request => request.action === 'removeProfile')), false)
  await trigger.click()
  await dialog.getByRole('button', { name: '移除记录' }).click()
  await page.waitForURL('**/#/instances')
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(request => request.action === 'removeProfile').map(request => request.id)), [id])
})

test('导出会验证路径，自动生成密码并提交所选范围', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  const submit = dialog.getByRole('button', { name: '加密导出' })
  const savePath = dialog.locator('#export-path')
  const scopeHelp = dialog.locator('#export-scope-help')
  assert.equal(await dialog.getByRole('radio', { name: '仅凭证', exact: true }).getAttribute('aria-checked'), 'true')
  assert.equal(await dialog.locator('#export-scope').getByRole('radio').count(), 2)
  await scopeHelp.filter({ hasText: /^导出前请先停止实例。导出的凭证可用于在新的独立实例中恢复登录。$/ }).waitFor()
  await dialog.getByRole('radio', { name: '凭证和资料', exact: true }).click()
  await scopeHelp.filter({ hasText: /^包含登录凭证和本地实例资料。导出前请先停止实例。$/ }).waitFor()
  const [optionsBox, helpBox, pathBox] = await Promise.all([
    dialog.locator('#export-scope').boundingBox(), scopeHelp.boundingBox(), savePath.boundingBox(),
  ])
  assert.ok(optionsBox && helpBox && pathBox)
  assert.ok(optionsBox.y + optionsBox.height <= helpBox.y)
  assert.ok(helpBox.y + helpBox.height <= pathBox.y)
  assert.equal(await dialog.getByRole('textbox', { name: '保存位置', exact: true }).getAttribute('placeholder'), '选择 .mawemig 文件的保存位置')
  await dialog.getByText('请使用新文件名，不能覆盖已有文件。', { exact: true }).waitFor()
  await assertFieldLayout(dialog, 'export-path', '选择保存位置')
  assert.equal(await savePath.inputValue(), 'C:\\Users\\Test\\Downloads\\测试 A.mawemig')
  await savePath.clear()
  await submit.click()
  assert.equal(await savePath.getAttribute('aria-invalid'), 'true')
  await assertFieldLayout(dialog, 'export-path', '选择保存位置')
  await dialog.getByRole('button', { name: '选择保存位置' }).click()
  assert.deepEqual(await page.evaluate(() => window.testRequests.find(r => r.action === 'chooseMigrationFile')),
    { action: 'chooseMigrationFile', save: true, id })
  assert.equal(await page.evaluate(() => window.testExports.length), 0)
  assert.equal(await dialog.locator('input[type="password"]').count(), 0)
  assert.equal(await dialog.getByRole('radio').count(), 2)
  await submit.click()
  await dialog.waitFor({ state: 'hidden' })
  const requests = await page.evaluate(() => window.testExports)
  assert.match(requests[0].sessionId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(requests, [{ id, path: 'C:/fixture/test.mawemig', sessionId: requests[0].sessionId, scope: 'instance' }])
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'exportInstance')), false)
  const result = page.getByRole('dialog', { name: '导出成功' })
  await result.getByText('C:/fixture/test.mawemig').waitFor()
  assert.equal(await page.evaluate(() => window.testGeneration), 1)
  await result.getByRole('button', { name: '完成' }).click()
  await result.waitFor({ state: 'hidden' })
})

test('下载目录返回较晚时保留用户手动选择的导出路径', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, holdExportPath: true })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const savePath = page.locator('#export-path')
  await page.waitForFunction(() => !!window.releaseExportPath)
  await savePath.fill(String.raw`D:/backup\custom.mawemig`)
  await page.evaluate(() => window.releaseExportPath())
  await page.getByRole('radio', { name: '凭证和资料', exact: true }).click()
  assert.equal(await savePath.inputValue(), String.raw`D:\backup\custom.mawemig`)
})

test('完整导出缺少凭证时保留表单并显示错误原因', async ({ openWorkspace }) => {
  const reason = '未找到可迁移的 Google 登录凭证。'
  const savePath = 'C:/fixture/antigravity-full.mawemig'
  const page = await openWorkspace({
    path, exportError: reason,
    profiles: [{
      id, app: 'antigravity', name: '测试 A', source: 'managed', root: 'C:/fixture/antigravity',
      note: '', color: '#be185d', proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01T00:00:00Z',
    }],
  })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  const full = dialog.getByRole('radio', { name: '凭证和资料', exact: true })
  const submit = dialog.getByRole('button', { name: '加密导出' })
  await full.click()
  await dialog.locator('#export-path').fill(savePath)
  await submit.click()
  await dialog.getByRole('alert').filter({ hasText: reason }).waitFor()
  assert.equal(await dialog.locator('#export-scope').getByRole('radio').count(), 2)
  assert.ok(await full.isChecked())
  assert.equal(await dialog.locator('#export-path').inputValue(), savePath)
  const exportRequests = await page.evaluate(() => window.testExports)
  assert.deepEqual(exportRequests.map(({ scope, path }) => [scope, path]), [['instance', savePath]])
  assert.equal(await page.getByRole('dialog', { name: '导出成功' }).count(), 0)
})

test('导出时禁止重复提交和关闭，失败后保留密码，取消后清空', async ({ openWorkspace }) => {
  const page = await openWorkspace({
    path, viewport: { width: 720, height: 520 }, exportDelay: 750,
    runtimes: [{ id, state: 'running' }],
    exportError: 'Stop the instance before exporting a migration package.', exportErrorKey: 'migration.stopToExport',
  })
  const open = page.getByRole('button', { name: '导出', exact: true })
  await open.click()
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  await dialog.locator('#export-path').fill('C:/fixture/example.mawemig')
  await dialog.getByRole('button', { name: '加密导出' }).click()
  assert.equal(await page.getByRole('button', { name: '导出中…' }).isDisabled(), true)
  await page.keyboard.press('Escape')
  await dialog.getByText('请先停止实例，再导出迁移包。', { exact: true }).waitFor()
  assert.equal(await dialog.locator('#export-path').inputValue(), 'C:/fixture/example.mawemig')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await open.click()
  assert.equal(await dialog.locator('#export-generated').count(), 0)
  assert.equal(await page.evaluate(() => window.testGeneration), 1)
  await dialog.getByRole('button', { name: '加密导出' }).click()
  await dialog.getByText('请先停止实例，再导出迁移包。', { exact: true }).waitFor()
  const attempts = await page.evaluate(() => window.testExports)
  assert.equal(attempts.length, 2)
  assert.notEqual(attempts[0].sessionId, attempts[1].sessionId)
  assert.deepEqual(await page.evaluate(() => window.discardedExports), [attempts[0].sessionId])
  assert.equal(await page.evaluate(() => window.testGeneration), 2)
  assert.ok(attempts.every(request => !('password' in request)))
})

test('停用的 ChatGPT 实例可以原地更新登录状态，失败时可重试', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, holdLoginUpdateOnce: true, loginUpdateErrorOnce: true })
  const entry = page.getByRole('button', { name: '更新凭证', exact: true })
  await entry.click()
  const dialog = page.getByRole('dialog', { name: '更新登录状态', exact: true })
  await dialog.getByText(/测试 A 的登录状态/).waitFor()
  const submit = dialog.getByRole('button', { name: '更新登录状态', exact: true })
  const password = dialog.getByLabel('迁移包密码')
  await submit.click()
  await dialog.getByText('请选择迁移包文件。', { exact: true }).waitFor()
  await assertFieldLayout(dialog, 'login-update-package', '选择导入文件')
  assert.equal(await password.getAttribute('aria-invalid'), 'true')
  await dialog.getByRole('button', { name: '选择导入文件' }).click()
  await dialog.locator('input[value="C:/fixture/test.mawemig"]').waitFor()
  await password.fill('package-test-password')
  await submit.click()
  await page.waitForFunction(() => typeof window.releaseLoginUpdate === 'function')
  const updating = page.getByRole('button', { name: '正在更新登录状态…' })
  assert.equal(await updating.isDisabled(), true)
  await page.keyboard.press('Escape')
  await updating.waitFor()
  await page.evaluate(() => window.releaseLoginUpdate())
  await dialog.getByText('迁移包中的账号与原实例不同。', { exact: true }).waitFor()
  assert.equal(await password.inputValue(), '')
  assert.equal(await dialog.getByLabel('资料包').inputValue(), 'C:/fixture/test.mawemig')
  await password.fill('package-test-password')
  await submit.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText('登录状态已更新', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, '#' + path)
  assert.deepEqual(await page.evaluate(() => window.testRequests
    .filter(request => ['updateInstanceLogin', 'importInstance', 'start'].includes(request.action))
    .map(({ action, id, path }) => [action, id, path])), [
    ['updateInstanceLogin', id, 'C:/fixture/test.mawemig'],
    ['updateInstanceLogin', id, 'C:/fixture/test.mawemig'],
  ])
})

test('自动密码一键导出，成功后可定位文件和主动复制，关闭后不会复用密码', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  const open = page.getByRole('button', { name: '导出', exact: true })
  await open.click()
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  assert.equal(await dialog.getByText('自定义密码').count(), 0)
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  assert.equal(await dialog.locator('#export-generated').count(), 0)
  const submit = dialog.getByRole('button', { name: '加密导出' })
  await submit.click()
  const result = page.getByRole('dialog', { name: '导出成功' })
  const code = await result.locator('#export-generated').innerText()
  const [request] = await page.evaluate(() => window.testExports)
  assert.equal(request.path, 'C:\\Users\\Test\\Downloads\\测试 A.mawemig')
  assert.equal('password' in request, false)
  assert.equal(await page.evaluate(() => window.testCommands.includes('generate_migration_password')), false)
  assert.equal(code, 'K7MW-P9RX-4NHT-8YQF-3VDC-6BZE-2JG1')
  assert.equal(await page.evaluate(() => window.testCopied), undefined)
  await result.getByRole('button', { name: '打开文件夹' }).click()
  assert.deepEqual(await page.evaluate(() => window.revealedPackage), { path: request.path })
  await result.getByRole('button', { name: '复制密码' }).click()
  await result.getByRole('button', { name: '已复制' }).waitFor()
  assert.equal(await page.evaluate(() => window.testCopied), code)
  await result.getByRole('button', { name: '完成' }).click()
  await result.waitFor({ state: 'detached' })
  await open.click()
  await submit.click()
  assert.notEqual(await result.locator('#export-generated').innerText(), code)
})

test('生成失败、文件重名后可以重试，成功页使用实际写包的密码', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, generationFailsOnce: true, exportErrorOnce: '文件重名' })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  const submit = dialog.getByRole('button', { name: '加密导出' })
  await submit.click()
  await dialog.getByText(/无法生成密码/).waitFor()
  assert.equal(await page.evaluate(() => window.testGeneration), undefined)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'exportInstance')), false)
  await submit.click()
  await dialog.getByText('文件重名').waitFor()
  assert.equal(await page.locator('#export-generated').count(), 0)
  await dialog.locator('#export-path').fill('D:/backup/new.mawemig')
  await submit.click()
  const result = page.getByRole('dialog', { name: '导出成功' })
  await result.getByText('D:/backup/new.mawemig').waitFor()
  const code = await result.locator('#export-generated').innerText()
  const attempts = await page.evaluate(() => window.testExports)
  assert.equal(attempts.length, 3)
  assert.ok(attempts.every(request => request.sessionId === attempts[0].sessionId && !('password' in request)))
  assert.equal(code, 'K7MW-P9RX-4NHT-8YQF-3VDC-6BZE-2JG1')
  assert.equal(await page.evaluate(() => window.testGeneration), 1)
})

test('失败后按 Esc 丢弃导出会话，新对话框使用新的会话', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, exportErrorOnce: '文件重名' })
  const open = page.getByRole('button', { name: '导出', exact: true })
  const dialog = page.getByRole('dialog', { name: '导出实例' })
  const submit = dialog.getByRole('button', { name: '加密导出' })
  await open.click()
  await submit.click()
  await dialog.getByText('文件重名', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.discardedExports.length === 1)
  await open.click()
  await submit.click()
  const password = await page.locator('#export-generated').innerText()
  const [first, second] = await page.evaluate(() => window.testExports)
  assert.notEqual(first.sessionId, second.sessionId)
  assert.deepEqual(await page.evaluate(() => window.discardedExports), [first.sessionId])
  assert.equal(password, 'K7MW-P9RX-4NHT-8YQF-3VDC-6BZE-2JG2')
})

test('复制失败仍可手动记录，点击完成直接关闭', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, copyFails: true, revealFails: true, viewport: { width: 720, height: 520 } })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.getByRole('button', { name: '加密导出' }).click()
  const result = page.getByRole('dialog', { name: '导出成功' })
  await result.getByRole('button', { name: '打开文件夹' }).click()
  await result.getByText(/无法定位迁移包/).waitFor()
  await result.getByRole('button', { name: '复制密码' }).click()
  await result.getByText(/复制失败/).waitFor()
  assert.match(await result.locator('#export-generated').innerText(), /K7MW/)
  await result.getByRole('button', { name: '完成' }).click()
  await result.waitFor({ state: 'detached' })
})

test('未复制密码也可通过完成、Esc、遮罩或关闭按钮直接退出', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  const result = page.getByRole('dialog', { name: '导出成功' })
  for (const dismiss of [
    () => result.getByRole('button', { name: '完成' }).click(),
    () => page.keyboard.press('Escape'),
    () => page.mouse.click(12, 12),
    () => result.getByRole('button', { name: /关闭|Close/ }).click(),
  ]) {
    await page.getByRole('button', { name: '导出', exact: true }).click()
    await page.getByRole('button', { name: '加密导出' }).click()
    await result.locator('#export-generated').waitFor()
    await dismiss()
    await result.waitFor({ state: 'detached' })
  }
  assert.equal(await page.evaluate(() => window.testCopied), undefined)
})
