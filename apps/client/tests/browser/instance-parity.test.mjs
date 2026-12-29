import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

const id = '11111111-1111-4111-8111-111111111111'
const path = '/instances/' + id
const button = (root, name) => root.getByRole('button', { name, exact: true })

test('详情页在六种运行状态下保留操作入口和禁用条件', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path })
  const toolbar = page.locator('#page-actions')
  await button(toolbar, '启动').waitFor()
  for (const [state, primary, enabled, restart, force] of [
    ['running', '停止', true, true, true],
    ['starting', '启动中', false, false, false],
    ['stopping', '停止中', false, false, true],
    ['unknown', '停止', true, false, true],
    ['error', '启动', true, null, null],
    ['stopped', '启动', true, null, null],
  ]) {
    await page.evaluate(({ id, state }) => window.testRuntime({ profiles: [{ id, state, visible: true }] }), { id, state })
    await page.locator('header [data-runtime-state="' + state + '"]').first().waitFor()
    assert.equal(await button(toolbar, primary).isEnabled(), enabled, state)
    assert.equal(await button(toolbar, '定位').count(), Number(state === 'running'), state)
    for (const [name, expected] of [['重启', restart], ['强制结束', force]]) {
      const action = button(toolbar, name)
      assert.equal(await action.count() ? await action.isEnabled() : null, expected, state + name)
    }
    assert.equal(await button(page, '导出').isEnabled(), true)
    assert.equal(await button(page, '更新凭证').isEnabled(), primary === '启动')
    assert.equal(await button(page, '移除').isEnabled(), primary === '启动')
  }
  await page.evaluate(() => window.emitDesktopEvent('runtime-error', { message: 'monitor offline' }))
  await page.getByText('监控暂不可用', { exact: true }).waitFor()
  for (const name of ['启动', '更新凭证', '移除']) assert.ok(await button(page, name).isDisabled())
})

test('采样缺失按列显示，辅助进程与其他实例不计入汇总', async ({ openWorkspace }) => {
  const main = { pid: 101, parentPid: 1, profileId: id, role: 'main', name: 'ChatGPT.exe', cpu: 3, memory: 1048576 }
  const child = { ...main, pid: 102, parentPid: 101, role: 'child', cpu: null }
  const page = await openWorkspace({ path, processes: [
    main, child, { ...main, pid: 103, role: 'helper' }, { ...main, pid: 104, profileId: 'other' },
  ] })
  const values = page.locator('dl[aria-label="资源状态"] dd')
  await values.first().waitFor()
  assert.deepEqual(await values.allTextContents(), ['—', '2 MB', '2'])
  await page.evaluate(main => window.testRuntime({ processes: [{ ...main, memory: null }] }), main)
  await values.first().getByText('3.0%', { exact: true }).waitFor()
  assert.deepEqual(await values.allTextContents(), ['3.0%', '—', '1'])
  await page.evaluate(() => window.testRuntime({ processes: [] }))
  await values.last().getByText('0', { exact: true }).waitFor()
  assert.deepEqual(await values.allTextContents(), ['—', '—', '0'])
})

test('操作入口和汇总使用快照结果，错误文案不触发强制结束通知', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, runtimes: [{
    id, state: 'running', error: '停止超时', errorCode: 'START_FAILED',
    metrics: { count: 3, cpu: 8.25, memory: 1048576 },
    capabilities: { canStop: true, canFocus: false, canRestart: false, canForceStop: false },
  }] })
  const toolbar = page.locator('#page-actions')
  await button(toolbar, '停止').waitFor()
  assert.equal(await button(toolbar, '定位').count(), 0)
  assert.ok(await button(toolbar, '重启').isDisabled())
  assert.equal(await button(page.getByRole('region', { name: '通知' }), '强制结束').count(), 0)
  assert.deepEqual(await page.locator('dl[aria-label="资源状态"] dd').allTextContents(), ['8.3%', '1 MB', '3'])
})

test('新增实例自动避开同名项，切换应用保留已输入的名称和原有默认值', async ({ openWorkspace }) => {
  const proxy = { mode: 'direct', url: '' }
  const profile = { id, name: 'CHATGPT 2', source: 'managed', app: 'chatgpt', color: '#123456',
    proxy, note: '', root: 'C:/fixture/original', createdAt: '2026-01-01' }
  const page = await openWorkspace({ profiles: [profile], defaultProxy: proxy })
  await button(page, '新增').click()
  const name = page.locator('#profile-name')
  assert.equal(await name.inputValue(), 'ChatGPT 3')
  assert.equal(await page.locator('#profile-color').inputValue(), '#be185d')
  await name.fill('自定义名称')
  await page.getByRole('radio', { name: 'Claude', exact: true }).click()
  assert.equal(await name.inputValue(), '自定义名称')
  assert.ok(await page.getByRole('radio', { name: '直连' }).isChecked())
  await page.getByRole('checkbox', { name: '保存后启动' }).uncheck()
  await button(page, '保存实例').click()
  await name.waitFor({ state: 'hidden' })
  const requests = await page.evaluate(() => window.testRequests.filter(r => ['saveProfile', 'start'].includes(r.action)))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].profile.name, '自定义名称')
  assert.deepEqual(requests[0].profile.proxy, proxy)
})

test('新建表单使用随配置返回的后端建议值，打开和切换应用均无需另发请求', async ({ openWorkspace }) => {
  const page = await openWorkspace({ profileDefaults: {
    color: '#123456', proxy: { mode: 'direct', url: '' },
    suggestions: {
      chatgpt: { independent: '预设一', origin: '源一' },
      claude: { independent: '预设二', origin: '源二' },
    },
  } })
  await button(page, '新增').click()
  const name = page.locator('#profile-name')
  assert.equal(await name.inputValue(), '预设一')
  assert.equal(await page.locator('#profile-color').inputValue(), '#123456')
  assert.ok(await page.getByRole('radio', { name: '直连' }).isChecked())
  await page.getByRole('radio', { name: 'Claude', exact: true }).click()
  assert.equal(await name.inputValue(), '预设二')
  await page.getByRole('radio', { name: '源实例' }).click()
  assert.equal(await name.inputValue(), '源二')
  assert.equal(await page.evaluate(() => window.testRequests.filter(r => r.action === 'profileDefaults').length), 0)
})

test('接入历史资料后候选项消失，移除管理记录后立即恢复', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const attach = button(page, '接入已有资料')
  await attach.click()
  await button(page, '接入 历史 C').click()
  await page.getByRole('checkbox', { name: '保存后启动' }).uncheck()
  await button(page, '保存实例').click()
  await page.locator('#profile-name').waitFor({ state: 'hidden' })
  assert.equal(await attach.count(), 0)
  await page.getByRole('navigation', { name: '工作空间导航' }).getByRole('link', { name: '历史 C' }).click()
  const remove = button(page, '移除')
  await remove.waitFor()
  assert.ok(await remove.isDisabled())
  // The actual engine publishes a fresh sample after registering the profile.
  await page.evaluate(() => window.testRuntime({}))
  await remove.click()
  await button(page.getByRole('alertdialog'), '移除记录').click()
  await page.waitForURL('**/#/instances')
  await attach.click()
  await button(page, '接入 历史 C').waitFor()
  assert.deepEqual(await page.evaluate(() => window.testLaunches), [])
})

test('快捷方式冷启动只执行一次，缺失实例不发送生命周期请求', async ({ openWorkspace }) => {
  const page = await openWorkspace({ destinations: [{ kind: 'open', id, action: 'start' }] })
  await page.waitForURL('**/#' + path)
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'start'))
  await page.evaluate(() => window.testLaunch({ kind: 'missing' }))
  await page.getByRole('region', { name: '通知' }).getByText('快捷方式对应的实例不存在，可能已被移除。').waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => ['start', 'focus'].includes(r.action))),
    [{ action: 'start', id }])
})

test('首次发现完成前到达的启动请求按顺序处理，重复唤醒不重放', async ({ openWorkspace }) => {
  const second = '22222222-2222-4222-8222-222222222222'
  const page = await openWorkspace({ holdDiscovery: true, destinations: [{ kind: 'open', id, action: 'start' }] })
  await page.waitForFunction(() => !!window.completeDiscovery)
  await page.evaluate(second => {
    window.testLaunch({ kind: 'open', id: second, action: 'focus' })
    window.emitDesktopEvent('launch-request')
  }, second)
  assert.equal(await page.evaluate(() => window.testCommands.includes('take_launches')), false)
  await page.evaluate(() => window.completeDiscovery())
  await page.waitForURL('**/#/instances/' + second)
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'focus'))
  await page.evaluate(() => window.emitDesktopEvent('launch-request'))
  await page.waitForFunction(() => window.testCommands.filter(c => c === 'take_launches').length === 2)
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => ['start', 'focus'].includes(r.action))),
    [{ action: 'start', id }, { action: 'focus', id: second }])
  assert.equal(await page.evaluate(() => window.testCommands.some(c => ['startup_arguments', 'set_tray_profiles'].includes(c))), false)
})

async function holdShortcutStart(openWorkspace) {
  const page = await openWorkspace({ holdStartOnce: true })
  await page.waitForFunction(() => window.testCommands.includes('take_launches'))
  await page.evaluate(id => window.testLaunch({ kind: 'open', id, action: 'start' }), id)
  await page.waitForFunction(() => !!window.releaseStart)
  return page
}

test('启动尚未返回时重复触发同一快捷方式不会补发启动，结束后仍可再次启动', async ({ openWorkspace }) => {
  const page = await holdShortcutStart(openWorkspace)
  await page.evaluate(id => {
    window.testLaunch({ kind: 'open', id, action: 'start' })
    // A following destination proves the duplicate has been consumed while the first is busy.
    window.testLaunch({ kind: 'missing' })
  }, id)
  await page.getByRole('region', { name: '通知' }).getByText('快捷方式对应的实例不存在，可能已被移除。').waitFor({ timeout: 4000 })
  await page.evaluate(() => window.releaseStart())
  const start = button(page.locator('#page-actions'), '启动')
  await start.waitFor()
  await page.locator('#page-actions button:enabled').first().waitFor()
  assert.ok(await start.isEnabled())
  const count = () => page.evaluate(() => window.testRequests.filter(r => r.action === 'start').length)
  assert.equal(await count(), 1)
  await page.evaluate(id => window.testLaunch({ kind: 'open', id, action: 'start' }), id)
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'start').length >= 2)
  assert.equal(await count(), 2)
})

test('启动 A 未完成时打开 B 的详情立即跳转，A 完成后不抢回页面', async ({ openWorkspace }) => {
  const page = await holdShortcutStart(openWorkspace)
  const second = '22222222-2222-4222-8222-222222222222'
  await page.evaluate(id => window.testLaunch({ kind: 'open', id, action: null }), second)
  const url = '**/#/instances/' + second
  await page.waitForURL(url, { timeout: 4000 })
  await page.evaluate(() => window.releaseStart())
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'logs'))
  assert.equal(new URL(page.url()).hash, '#/instances/' + second)
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => ['start', 'focus'].includes(r.action))),
    [{ action: 'start', id }])
})

test('运行中修改代理立即显示等待重启，切回原代理立即清除，无需等下一次采样', async ({ openWorkspace }) => {
  const running = { id, state: 'running', visible: true, appliedProxy: { mode: 'system', url: '' } }
  const page = await openWorkspace({ path, runtimes: [running] })
  const badge = page.getByText('等待重启', { exact: true })
  const change = async mode => {
    await button(page, '编辑').click()
    await page.getByRole('radio', { name: mode, exact: true }).click()
    await button(page, '保存实例').click()
    await page.locator('#profile-name').waitFor({ state: 'detached' })
  }
  await button(page, '编辑').waitFor()
  const previous = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('engine_request', { request: { action: 'snapshot' } }))
  await change('直连')
  assert.ok(await badge.isVisible())
  await page.evaluate(previous => window.testRuntime(previous), previous)
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'bootstrap'))
  assert.ok(await badge.isVisible())
  await page.evaluate(() => window.testRuntime({}))
  await change('跟随系统')
  assert.equal(await badge.count(), 0)
  await page.evaluate(running => window.testRuntime({ profiles: [{ ...running, proxyPending: true }] }), running)
  await badge.waitFor()
})

test('保存返回前已收到同版本运行快照时，保留最新的代理状态', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path, runtimes: [{
    id, state: 'running', visible: true, appliedProxy: { mode: 'system', url: '' },
  }] })
  await button(page, '编辑').click()
  await page.getByRole('radio', { name: '直连', exact: true }).click()
  await page.evaluate(id => {
    const ipc = window.__TAURI_INTERNALS__
    const invoke = ipc.invoke.bind(ipc)
    ipc.invoke = async (command, args) => {
      const value = await invoke(command, args)
      if (command === 'engine_request' && args.request.action === 'saveProfile') {
        window.testRuntime({ profiles: [{ id, state: 'running', visible: true, appliedProxy: { mode: 'direct', url: '' } }] })
      }
      return value
    }
  }, id)
  await button(page, '保存实例').click()
  await page.locator('#profile-name').waitFor({ state: 'detached' })
  assert.equal(await page.getByText('等待重启', { exact: true }).count(), 0)
})

test('修改默认代理和新增实例后，下次打开表单立即使用新代理和新名称', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances' })
  await page.getByRole('radio', { name: '直连', exact: true }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.settings?.defaultProxy.mode === 'direct'))
  await page.evaluate(() => { location.hash = '#/instances' })
  await button(page, '新增').click()
  const name = page.locator('#profile-name')
  assert.equal(await name.inputValue(), 'ChatGPT 3')
  assert.ok(await page.getByRole('radio', { name: '直连' }).isChecked())
  await page.getByRole('checkbox', { name: '保存后启动' }).uncheck()
  await button(page, '保存实例').click()
  await name.waitFor({ state: 'detached' })
  await button(page, '新增').click()
  assert.equal(await name.inputValue(), 'ChatGPT 4')
  assert.ok(await page.getByRole('radio', { name: '直连' }).isChecked())
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'profileDefaults')), false)
})
