import assert from 'node:assert/strict'
import { test } from './workspace.mjs'
import { assertFieldLayout, assertProxyLayout } from './field-layout.mjs'

function installSettingsFixture(options = {}) {
  let update = options.update
  const calls = window.settingsCalls = []
  // Both scripts run at document creation. Handle either initialization order.
  function decorate(internals) {
    if (!internals) return internals
    const invoke = internals.invoke.bind(internals)
    internals.invoke = async (cmd, args) => {
      calls.push({ cmd, args })
      if (cmd === 'cli_paths') return options.cliPaths
      if (update && cmd === 'update_status') return update
      if (update && cmd === 'download_update') {
        const phase = options.failDownload ? 'downloadFailed' : 'ready'
        options.failDownload = false
        update = { ...update, revision: update.revision + 1, phase }
        window.emitDesktopEvent('desktop-update', update)
        return phase === 'ready'
      }
      if (cmd === 'engine_request') {
        if (['bootstrap', 'discoverSources'].includes(args.request.action) && options.corrupt) throw { code: 'CONFIG_CORRUPT', message: '配置损坏', backupAvailable: true }
        if (args.request.action === 'saveSettings' && options.failSettingsOnce) {
          options.failSettingsOnce = false
          throw { code: 'SAVE_FAILED', message: '设置保存失败，请重试。' }
        }
        if (args.request.action === 'restore') {
          options.corrupt = false
          return invoke(cmd, { request: { action: 'bootstrap' } })
        }
      }
      return invoke(cmd, args)
    }
    return internals
  }
  let internals = decorate(window.__TAURI_INTERNALS__)
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true, get: () => internals, set: next => { internals = decorate(next) },
  })
}

async function openSection(openWorkspace, section, fixture = {}) {
  const page = await openWorkspace({ initialize: installSettingsFixture, fixture })
  if (fixture.corrupt) await page.getByRole('alertdialog').getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '设置', exact: true })
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: section, exact: true }).click()
  return { page, settings: settings.getByRole('region', { name: section, exact: true }) }
}

test('恢复默认设置需要确认，同时恢复常规表单、外观和快捷键，保留实例', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings', theme: 'dark', initialize: () => {
    localStorage.setItem('multi-awe.navigation-shortcuts', JSON.stringify({
      create: 'Control+N', search: 'Alt+K', assistant: 'Control+A', instances: 'Control+I', settings: 'Control+,',
    }))
  } })
  const path = page.getByLabel('资料根目录', { exact: true })
  const advanced = page.getByRole('region', { name: '配置与日志', exact: true })
  await advanced.getByRole('button', { name: '打开配置目录' }).waitFor()
  await advanced.getByRole('button', { name: '打开日志' }).waitFor()
  assert.equal(await page.locator('details[data-setting="advanced"]').count(), 0)
  const reset = page.getByRole('button', { name: '恢复默认设置', exact: true })
  const dialog = page.getByRole('alertdialog', { name: '恢复默认设置？' })
  await reset.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(await page.locator('html.dark').count(), 1)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'resetSettings')), false)
  await reset.click()
  await dialog.getByRole('button', { name: '恢复', exact: true }).click()
  await page.locator('html.light').waitFor()
  await page.getByRole('button', { name: '实例', exact: true }).click()
  assert.equal(await path.inputValue(), 'C:/fixture')
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('multi-awe.navigation-shortcuts')).search), 'Control+K')
  assert.equal(await page.evaluate(() => window.testRequests.filter(r => r.action === 'resetSettings').length), 1)
  await page.getByRole('button', { name: '返回工作区' }).click()
  await page.getByRole('link', { name: '测试 A', exact: true }).waitFor()
})

test('「常规」和「实例」去掉设置分组外框，侧栏直接打开快捷键', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings' })
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const main = page.locator('#main-content')
  async function assertNoFrame(selector) {
    const row = main.locator(selector)
    await row.waitFor()
    assert.equal(await row.evaluate(el => {
      for (let node = el; node && node.id !== 'main-content'; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (parseFloat(style.borderLeftWidth) && parseFloat(style.borderRightWidth)) return true
      }
      return false
    }), false, selector)
  }
  for (const name of ['theme', 'language', 'close', 'advanced', 'updates']) {
    await assertNoFrame('[data-setting="' + name + '"]')
  }
  assert.equal(await main.getByText('快捷键', { exact: true }).count(), 0)
  const left = (await main.getByRole('heading', { name: '外观与语言' }).boundingBox()).x
  for (const label of ['界面主题', '界面语言', '关闭窗口时', '配置目录', '运行日志', '恢复默认设置']) {
    const text = main.getByText(label, { exact: true }).filter({ visible: true }).first()
    assert.ok(Math.abs((await text.boundingBox()).x - left) < 1, label)
  }
  assert.equal(await main.locator('[data-setting="theme"] [role="radio"] svg').count(), 3)
  await main.getByRole('combobox', { name: /界面语言/ }).waitFor()
  await main.getByRole('button', { name: '版本记录' }).locator('svg').waitFor()
  await nav.getByRole('button', { name: '实例', exact: true }).click()
  await assertNoFrame('[data-setting="root"]')
  const browse = main.getByRole('button', { name: '选择默认资料目录' })
  await browse.locator('svg').waitFor()
  await main.getByRole('button', { name: '重新检测' }).locator('svg').waitFor()
  await nav.getByRole('button', { name: '快捷键', exact: true }).click()
  await page.waitForURL('**/#/settings/shortcuts')
  await assertNoFrame('[data-setting="key-search"]')
  await main.getByRole('button', { name: '修改“打开设置”的快捷键' }).waitFor()
})

test('快捷键独立页面直接显示全部命令，窄屏可通过抽屉搜索更新', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/shortcuts', viewport: { width: 1318, height: 858 } })
  const main = page.locator('#main-content')
  const keys = main.getByRole('region', { name: '快捷键', exact: true })
  const input = await keys.boundingBox()
  const content = await main.boundingBox()
  const titleBar = await page.locator('.window-titlebar').boundingBox()
  const sidebar = await page.getByRole('navigation', { name: '设置分类' }).boundingBox()
  assert.equal(content.y, titleBar.y + titleBar.height)
  assert.equal(sidebar.y, content.y)
  assert.equal(sidebar.height, content.height)
  assert.equal(content.x - sidebar.x - sidebar.width, 8)
  assert.equal(page.viewportSize().height - content.y - content.height, 8)
  assert.ok(input.width <= 976 && input.width > 700)
  assert.ok(Math.abs(input.x + input.width / 2 - content.x - content.width / 2) < 16)
  assert.equal(await keys.getByRole('button', { name: /修改.*快捷键/ }).count(), 4)
  await keys.getByRole('heading', { name: '快捷键', level: 2 }).waitFor()
  assert.equal(await keys.locator('details').count(), 0)
  assert.equal(await keys.getByRole('button', { name: /修改.*快捷键/ }).locator('svg').count(), 4)
  assert.equal(await page.getByRole('button', { name: '快捷键', exact: true }).getAttribute('aria-current'), 'page')
  await keys.getByRole('button', { name: '恢复默认快捷键' }).waitFor()
  await page.setViewportSize({ width: 390, height: 650 })
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.locator('.window-titlebar').getByRole('button', { name: '展开或折叠侧栏' }).click()
  const nav = page.getByRole('dialog').getByRole('navigation')
  const filter = nav.getByRole('combobox', { name: '搜索设置' })
  await filter.fill('更新')
  await filter.press('Enter')
  await page.waitForURL('**/#/settings')
  await main.getByRole('heading', { name: '关于', exact: true }).waitFor()
  await main.locator('[data-setting="updates"][data-located]').waitFor()
  assert.equal((await main.boundingBox()).y, titleBar.y + titleBar.height)
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth))
})

test('设置显示五个分类，搜索可定位并复制 CLI 和 Skill 各自的路径', async ({ openWorkspace }) => {
  const cliPaths = {
    path: String.raw`C:\Program Files\MultiAWE\cli\mawe.exe`,
    skill: String.raw`C:\Program Files\MultiAWE\skills\multiawe`,
  }
  const { page, settings } = await openSection(openWorkspace, 'AI集成', { cliPaths })
  await page.waitForURL('**/#/settings/cli')
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const integrations = nav.getByRole('button', { name: 'AI集成' })
  assert.equal(await integrations.getAttribute('aria-current'), 'page')
  assert.deepEqual(await nav.getByRole('button').allTextContents(), ['返回工作区', '常规', '实例', '快捷键', '登录维护', 'AI集成'])
  const search = nav.getByRole('combobox', { name: '搜索设置' })
  await search.fill('AI集成')
  assert.equal(await nav.getByRole('option').count(), 4)
  assert.match(await nav.getByRole('option').first().innerText(), /Skill 目录/)
  await search.press('Escape')
  for (const [term, path] of [['CLI', cliPaths.path], ['Skill', cliPaths.skill]]) {
    await nav.getByRole('button', { name: '常规' }).click()
    await page.waitForURL('**/#/settings')
    assert.equal(await page.getByRole('button', { name: /复制 (CLI|Skill) 路径/ }).count(), 0)
    await search.fill(term)
    await search.press('Enter')
    await page.waitForURL('**/#/settings/cli')
    const group = settings.getByRole('region', { name: term, exact: true })
    const copy = group.getByRole('button', { name: '复制 ' + term + ' 路径' })
    await group.locator('[data-located]').filter({ hasText: path }).waitFor()
    assert.ok(await copy.evaluate(el => el === document.activeElement))
    await copy.click()
    await settings.getByRole('button', { name: '已复制' }).waitFor()
    assert.equal(await page.evaluate(() => window.testCopied), path)
  }
})

test('CLI 和 Skill 分区展示可复制的命令和提示词，窄屏可换行', async ({ openWorkspace }) => {
  const cliPaths = {
    path: String.raw`C:\Users\O'Brien\Local Apps\MultiAWE\cli\mawe.exe`,
    skill: String.raw`C:\fixture\skills\multiawe`,
  }
  const page = await openWorkspace({ path: '/settings', initialize: installSettingsFixture, fixture: { cliPaths } })
  const search = page.getByRole('combobox', { name: '搜索设置' })
  await search.fill('PowerShell')
  await search.press('Enter')
  const panel = page.getByRole('region', { name: 'AI集成' })
  await panel.locator('[data-setting="cli-command"][data-located]').waitFor()
  assert.deepEqual(await panel.getByRole('heading', { level: 3 }).allTextContents(), ['Skill', 'CLI'])
  await page.setViewportSize({ width: 390, height: 720 })
  for (const [name, path, label, expected] of [
    ['CLI', cliPaths.path, '复制命令', String.raw`& 'C:\Users\O''Brien\Local Apps\MultiAWE\cli\mawe.exe' instance list`],
    ['Skill', cliPaths.skill, '复制提示词', '用 MultiAWE 列出所有实例，并标出哪些正在运行。'],
  ]) {
    const group = panel.getByRole('region', { name, exact: true })
    await group.getByText(path, { exact: true }).waitFor()
    await group.getByText(expected, { exact: true }).waitFor()
    await group.getByRole('button', { name: label }).click()
    await page.waitForFunction(value => window.testCopied === value, expected)
    assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth))
  }
})

test('浏览器模式不显示 AI集成菜单和搜索结果', async ({ openWorkspace }) => {
  const page = await openWorkspace({ desktop: false, path: '/settings/cli' })
  const nav = page.getByRole('navigation', { name: '设置分类' })
  await page.getByRole('heading', { name: '常规', exact: true }).waitFor()
  assert.equal(await nav.getByRole('button', { name: 'AI集成' }).count(), 0)
  await nav.getByRole('combobox', { name: '搜索设置' }).fill('Skill')
  assert.equal(await nav.getByRole('option').count(), 0)
})

test('更新通知直接定位常规中的关于，更新失败可重试', async ({ openWorkspace }) => {
  const page = await openWorkspace({ initialize: installSettingsFixture, fixture: {
    update: { revision: 1, currentVersion: '1.8.0', phase: 'available', version: '1.8.1', notes: '## 修复示例\n- 修复路径', downloaded: 0, total: null, detail: null },
    failDownload: true,
  } })
  const entry = page.getByRole('link', { name: '设置', exact: true })
  assert.equal(await entry.getAttribute('aria-description'), '有新版本')
  await page.getByRole('button', { name: '版本与更新' }).click()
  await page.waitForURL('**/#/settings')
  const updates = page.getByRole('region', { name: '关于', exact: true })
  await updates.locator('[data-setting="updates"][data-located]').waitFor()
  await updates.getByText('MultiAWE 1.8.0', { exact: true }).waitFor()
  assert.equal(await updates.getByText('修复示例', { exact: true }).isVisible(), false)
  await updates.getByText('查看更新内容').click()
  await updates.getByText('修复示例', { exact: true }).waitFor()
  assert.equal(await updates.getByRole('button', { name: '检查更新' }).count(), 0)
  const actions = () => page.evaluate(() => window.settingsCalls.filter(call => ['download_update', 'install_update'].includes(call.cmd)))
  assert.deepEqual(await actions(), [])
  const apply = updates.getByRole('button', { name: '更新并重启', exact: true })
  await apply.click()
  await updates.getByText('下载或验证失败，请重试。', { exact: true }).waitFor()
  assert.deepEqual((await actions()).map(call => call.cmd), ['download_update'])
  await apply.click()
  await page.waitForFunction(() => window.settingsCalls.some(call => call.cmd === 'install_update'))
  assert.deepEqual((await actions()).map(call => [call.cmd, call.args.version]), [
    ['download_update', '1.8.1'], ['download_update', '1.8.1'], ['install_update', '1.8.1'],
  ])
})

test('搜索新旧设置名称都显示精简后的标签', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings' })
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const search = nav.getByRole('combobox', { name: '搜索设置' })
  for (const [query, label] of [
    ['实例管理', '应用检测'], ['新建实例的默认设置', '资料根目录'], ['默认设置', '代理模式'],
    ['默认资料根目录', '资料根目录'], ['默认代理模式', '代理模式'], ['端口', '代理模式'],
    ['高级', '运行日志'], ['配置与日志', '恢复默认设置'],
  ]) {
    await search.fill(query)
    await nav.getByRole('option').getByText(label, { exact: true }).waitFor()
  }
  await search.fill('默认代理模式')
  await search.press('Enter')
  await page.waitForURL('**/#/settings/instances')
  await page.getByRole('radiogroup', { name: '代理模式', exact: true }).waitFor()
})

test('旧更新链接和配置与日志搜索能定位到常规下的对应行', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/updates', initialize: installSettingsFixture,
    fixture: { update: { revision: 1, currentVersion: '2.3.1', phase: 'current' } } })
  const updates = page.locator('[data-setting="updates"][data-located]')
  await updates.getByRole('button', { name: '检查更新' }).click()
  assert.ok(await page.evaluate(() => window.settingsCalls.some(call => call.cmd === 'check_update')))
  const search = page.getByRole('combobox', { name: '搜索设置' })
  await search.fill('运行日志')
  await search.press('Enter')
  await page.locator('[data-setting="logs"][data-located]').getByRole('button', { name: '打开日志' }).click()
  assert.ok(await page.evaluate(() => window.testRequests.some(r => r.action === 'openFolder' && r.target === 'logs')))
})

test('窄屏抽屉可搜索，修改目录后直接切换页面并返回实例列表', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances', viewport: { width: 390, height: 720 }, initialize: installSettingsFixture })
  const settings = page.getByRole('region', { name: '设置', exact: true })
  const toggle = page.getByRole('button', { name: '展开或折叠侧栏' })
  const drawer = page.getByRole('dialog')
  const nav = drawer.getByRole('navigation')
  const appearance = nav.getByRole('button', { name: '常规', exact: true })
  const general = nav.getByRole('button', { name: '实例', exact: true })
  const path = settings.getByLabel('资料根目录', { exact: true })
  await path.fill(String.raw`C:\fixture/unsaved`)
  await toggle.click()
  await general.waitFor()
  assert.equal(await general.getAttribute('aria-current'), 'page')

  const search = nav.getByRole('combobox', { name: '搜索设置' })
  await search.fill('代理')
  await nav.getByRole('option', { name: /代理模式/ }).waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  assert.equal(await path.inputValue(), String.raw`C:\fixture\unsaved`)

  await toggle.click()
  await appearance.click()
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  assert.ok(await page.evaluate(() => window.testRequests.some(r => r.action === 'saveSettings' && r.settings.defaultRoot === 'C:\\fixture\\unsaved')))
  await page.waitForURL('**/#/settings')
  await drawer.waitFor({ state: 'hidden' })
  await settings.getByRole('region', { name: '常规', exact: true }).waitFor()
  await toggle.click()
  assert.equal(await appearance.getAttribute('aria-current'), 'page')
  await search.fill('代理')
  await nav.getByRole('option', { name: /代理模式/ }).waitFor()
  await search.press('Enter')
  await page.waitForURL('**/#/settings/instances')
  await drawer.waitFor({ state: 'hidden' })
  await settings.getByRole('region', { name: '实例', exact: true }).waitFor()
  await settings.locator('[data-setting="proxy"][data-located]').waitFor()
  await toggle.click()
  assert.equal(await search.inputValue(), '')
  await drawer.getByRole('button', { name: '返回工作区', exact: true }).click()
  await page.waitForURL('**/#/instances')
  await drawer.waitFor({ state: 'hidden' })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
})

test('代理模式与资料根目录对齐，检查按钮提供提示，窄屏保留完整选项', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances', viewport: { width: 948, height: 720 } })
  const proxy = page.locator('[data-setting="proxy"]')
  const modes = proxy.getByRole('radiogroup', { name: '代理模式' })
  const check = proxy.getByRole('button', { name: '检查代理' })
  const address = proxy.getByLabel('IP 地址', { exact: true })
  const port = proxy.getByLabel('端口', { exact: true })
  const group = await modes.boundingBox()
  const button = await check.boundingBox()
  const centerY = box => box.y + box.height / 2
  assert.ok(Math.abs(centerY(group) - centerY(button)) <= 1)
  assert.ok(group.x + group.width < button.x)
  const root = await page.locator('[data-setting="root"]').boundingBox()
  const browse = await page.getByRole('button', { name: '选择默认资料目录' }).boundingBox()
  assert.equal(group.x, root.x)
  assert.equal(browse.x - group.x - group.width, 8)
  assert.equal(button.x, browse.x)
  await check.hover()
  await page.getByRole('tooltip').filter({ hasText: '检查代理' }).waitFor()
  assert.equal(await address.count(), 0)
  await modes.getByRole('radio', { name: '手动指定' }).click()
  assert.ok(await check.isDisabled())
  await address.fill('127.0.0.1')
  await address.press('Tab')
  await port.fill('7890')
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'saveSettings')), false)
  assert.ok(await check.isEnabled())
  await check.click()
  await proxy.getByText(/代理可用/).waitFor()
  assert.deepEqual(await modes.boundingBox(), group)
  assert.deepEqual(await check.boundingBox(), button)
  await page.setViewportSize({ width: 360, height: 760 })
  const narrow = await modes.boundingBox()
  const action = await check.boundingBox()
  assert.ok(Math.abs(centerY(action) - centerY(narrow)) <= 1)
  assert.ok(narrow.x + narrow.width < action.x)
  assert.ok(await modes.evaluate(el => [...el.querySelectorAll('[role=radio] span')].every(label => label.scrollWidth <= label.clientWidth)))
  await assertProxyLayout(proxy)
  await page.waitForFunction(() => {
    const row = document.querySelector('[data-setting="proxy"]')
    return row && row.scrollWidth <= row.clientWidth
  }, undefined, { timeout: 2000 })
  await modes.getByRole('radio', { name: '直连' }).click()
  assert.equal(await address.count(), 0)
  assert.equal(await port.count(), 0)
  assert.equal(await proxy.getByText(/代理可用/).count(), 0)
})

test('已有代理回填 IP 和端口，Tab 不提交，Esc 撤销，IPv6 按 HTTP 地址保存', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances', defaultProxy: { mode: 'manual', url: 'http://127.0.0.1:7890/' } })
  const ip = page.getByLabel('IP 地址', { exact: true })
  const port = page.getByLabel('端口', { exact: true })
  const saves = () => page.evaluate(() => window.testRequests.filter(r => r.action === 'saveSettings'))
  assert.equal(await ip.inputValue(), '127.0.0.1')
  assert.equal(await port.inputValue(), '7890')
  await ip.fill('192.168.1.1')
  await ip.press('Tab')
  assert.equal(await port.evaluate(el => el === document.activeElement), true)
  await port.press('Escape')
  assert.equal(await ip.inputValue(), '127.0.0.1')
  assert.equal((await saves()).length, 0)
  for (const invalid of ['0', '12.5', '12a', '65536', '']) {
    await port.fill(invalid)
    await port.press('Enter')
    await page.locator('[data-setting="proxy"]').getByText('请输入 1 至 65535 的整数。').waitFor()
  }
  assert.equal((await saves()).length, 0)
  await ip.fill('::1')
  await port.fill('65535')
  await port.press('Enter')
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'saveSettings'))
  assert.deepEqual((await saves()).map(r => r.settings.defaultProxy), [{ mode: 'manual', url: 'http://[::1]:65535' }])
  await page.getByRole('button', { name: '常规', exact: true }).click()
  await page.getByRole('button', { name: '实例', exact: true }).click()
  assert.equal(await ip.inputValue(), '::1')
  assert.equal(await port.inputValue(), '65535')
})

test('旧代理主机名和默认 HTTP 端口可回填及修改', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances', defaultProxy: { mode: 'manual', url: 'http://proxy.local' } })
  assert.equal(await page.getByLabel('IP 地址', { exact: true }).inputValue(), 'proxy.local')
  const port = page.getByLabel('端口', { exact: true })
  assert.equal(await port.inputValue(), '80')
  await port.fill('8080')
  await port.press('Enter')
  await page.waitForFunction(() => window.testRequests.some(r => r.settings?.defaultProxy.url === 'http://proxy.local:8080'))
})

test('settings validate root and proxy, check the proxy, and save native defaults', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '实例', { failSettingsOnce: true })
  const data = settings.getByRole('region', { name: '数据', exact: true })
  await data.getByLabel('资料根目录', { exact: true }).fill('')
  assert.deepEqual(await settings.getByRole('heading', { level: 3 }).allTextContents(),
    ['应用检测', '默认设置'])
  await settings.getByRole('region', { name: '网络代理', exact: true }).getByRole('radio', { name: '手动指定' }).click()
  const ip = settings.getByLabel('IP 地址', { exact: true })
  const port = settings.getByLabel('端口', { exact: true })
  await ip.fill('999.0.0.1')
  await port.fill('65536')
  await port.press('Enter')
  await settings.getByText('请选择默认资料位置', { exact: true }).waitFor()
  await assertFieldLayout(settings, 'default-root', '选择默认资料目录')
  await settings.getByText('请输入有效的 IP 地址。').waitFor()
  await settings.getByText('请输入 1 至 65535 的整数。').waitFor()
  assert.ok(await settings.getByRole('button', { name: '检查代理' }).isDisabled())
  assert.equal(await page.evaluate(() => window.testRequests.some(request => request.action === 'saveSettings')), false)
  await settings.getByRole('button', { name: '选择默认资料目录' }).click()
  await page.getByRole('region', { name: '通知' }).getByText('设置保存失败，请重试。', { exact: true }).waitFor()
  await settings.getByRole('button', { name: '选择默认资料目录' }).click()
  await ip.fill('127.0.0.1')
  await port.fill('7890')
  await settings.getByRole('button', { name: '检查代理' }).click()
  await settings.getByText('http://127.0.0.1:7890 · 代理可用').waitFor()
  await page.waitForFunction(() => window.testRequests.filter(r => r.action === 'saveSettings').length === 2)
  assert.equal(await page.evaluate(() => window.settingsCalls.filter(c => c.args?.request?.action === 'saveSettings').length), 3)
  const value = await page.evaluate(() => window.testRequests.filter(r => r.action === 'saveSettings').at(-1).settings)
  assert.deepEqual(value, {
    defaultRoot: 'C:/fixture/chosen', defaultProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
    closeBehavior: 'tray', theme: 'auto', locale: 'zh-CN',
  })
})

test('display language updates navigation, settings search, and native configuration', async ({ openWorkspace }) => {
  const page = await openWorkspace({ locale: 'zh-TW', theme: 'dark' })
  await page.locator('html[lang="zh-TW"]').waitFor()
  await page.getByRole('region', { name: '實例清單' }).waitFor()
  await page.getByRole('link', { name: '設定', exact: true }).click()
  await page.getByRole('combobox', { name: /介面語言/ }).click()
  await page.getByRole('option', { name: 'English (US)' }).click()
  await page.locator('html[lang="en-US"]').waitFor()
  const settings = page.getByRole('region', { name: 'Settings', exact: true })
  await settings.getByRole('heading', { name: 'Appearance and language', exact: true }).waitFor()
  await settings.getByRole('radio', { name: 'Dark', exact: true }).waitFor()
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  const search = nav.getByRole('combobox', { name: 'Search settings' })
  await search.fill('proxy')
  await nav.getByRole('option', { name: /Proxy mode/ }).waitFor()
  await search.press('Enter')
  await page.waitForURL('**/#/settings/instances')
  const general = settings.getByRole('region', { name: 'Instances', exact: true })
  await general.getByLabel('Data root').fill('')
  await general.getByLabel('Data root').press('Enter')
  await general.getByText('Choose a default data location', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.find(request => request.action === 'saveSettings').settings), {
    defaultRoot: 'C:/fixture', defaultProxy: { mode: 'system', url: '' }, closeBehavior: 'tray', theme: 'dark', locale: 'en-US',
  })
  await nav.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await page.getByRole('region', { name: 'Instance list' }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Assistant', exact: true }).count(), 0)
  await page.getByText('2 instances · 0 running', { exact: true }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Skip to content', exact: true }).count(), 1)
  await page.getByRole('link', { name: '测试 A', exact: true }).waitFor()
})

test('browser display language survives a reload and can switch back to simplified Chinese', async ({ openWorkspace }) => {
  const page = await openWorkspace({ desktop: false, viewport: { width: 390, height: 720 } })
  await page.locator('html[lang="zh-CN"]').waitFor()
  await page.getByRole('button', { name: '展开或折叠侧栏' }).click()
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '设置', exact: true })
  await settings.getByRole('combobox', { name: /界面语言/ }).click()
  await page.getByRole('option', { name: 'English (US)' }).click()
  await page.locator('html[lang="en-US"]').waitFor()
  await page.reload()
  await page.locator('html[lang="en-US"]').waitFor()
  await page.waitForURL('**/#/settings')
  await page.getByRole('combobox', { name: /language/i }).click()
  await page.getByRole('option', { name: '简体中文' }).click()
  await page.locator('html[lang="zh-CN"]').waitFor()
  await settings.getByRole('heading', { name: '常规', exact: true }).waitFor()
})

test('a corrupt native configuration can be restored from its backup in settings', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '实例', { corrupt: true })
  await settings.getByText('配置读取失败').waitFor()
  await settings.getByRole('button', { name: '从备份恢复，保留原文件' }).click()
  await settings.getByLabel('资料根目录', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.settingsCalls.filter(call => call.args?.request?.action === 'restore').length), 1)
})

test('目录输入支持 Esc 撤销、回车保存，代理和窗口设置立即生效', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '常规')
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const instances = nav.getByRole('button', { name: '实例', exact: true })
  await instances.click()
  const path = page.getByLabel('资料根目录', { exact: true })
  await path.fill('D:/draft')
  await path.press('Escape')
  assert.equal(await path.inputValue(), 'C:/fixture')
  await path.fill('D:/draft')
  await path.press('Enter')
  await page.waitForFunction(() => window.testRequests.some(r => r.settings?.defaultRoot === 'D:/draft'))
  await page.getByRole('radio', { name: '直连' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.settings?.defaultProxy.mode === 'direct'))
  await nav.getByRole('button', { name: '常规', exact: true }).click()
  await settings.getByRole('radio', { name: '退出管理器' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'saveSettings' && r.settings.closeBehavior === 'exit'))
  await instances.click()
  assert.equal(await path.inputValue(), 'D:/draft')
  assert.ok(await page.getByRole('radio', { name: '直连' }).isChecked())
})
