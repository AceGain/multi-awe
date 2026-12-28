import assert from 'node:assert/strict'
import { test } from './workspace.mjs'
import { assertFieldLayout } from './field-layout.mjs'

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
  const page = await openWorkspace({ path: '/settings/environment', theme: 'dark', initialize: () => {
    localStorage.setItem('multi-awe.navigation-shortcuts', JSON.stringify({
      create: 'Control+N', search: 'Alt+K', assistant: 'Control+A', instances: 'Control+I', settings: 'Control+,',
    }))
  } })
  const path = page.getByLabel('默认资料根目录', { exact: true })
  const reset = page.getByRole('button', { name: '恢复默认设置', exact: true })
  const dialog = page.getByRole('alertdialog', { name: '恢复默认设置？' })
  await reset.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(await page.locator('html.dark').count(), 1)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'resetSettings')), false)
  await reset.click()
  await dialog.getByRole('button', { name: '恢复', exact: true }).click()
  await page.locator('html.light').waitFor()
  await page.getByRole('button', { name: '实例与网络', exact: true }).click()
  assert.equal(await path.inputValue(), 'C:/fixture')
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('multi-awe.navigation-shortcuts')).search), 'Control+K')
  assert.equal(await page.evaluate(() => window.testRequests.filter(r => r.action === 'resetSettings').length), 1)
  await page.getByRole('button', { name: '返回工作区' }).click()
  await page.getByRole('link', { name: '测试 A', exact: true }).waitFor()
})

test('旧快捷键链接定位到常规，窄屏可通过抽屉搜索更新', async ({ openWorkspace }) => {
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
  await main.getByRole('heading', { name: '常规' }).waitFor()
  await page.setViewportSize({ width: 390, height: 650 })
  await page.locator('.window-titlebar').getByRole('button', { name: '展开或折叠侧栏' }).click()
  const nav = page.getByRole('dialog').getByRole('navigation')
  const filter = nav.getByRole('combobox', { name: '搜索设置' })
  await filter.fill('更新')
  await filter.press('Enter')
  await page.waitForURL('**/#/settings/updates')
  await main.getByRole('heading', { name: '关于与更新' }).waitFor()
  assert.equal((await main.boundingBox()).y, titleBar.y + titleBar.height)
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth))
})

test('关于与更新紧跟 AI集成，搜索可定位并复制 CLI 和 Skill 各自的路径', async ({ openWorkspace }) => {
  const cliPaths = {
    path: String.raw`C:\Program Files\MultiAWE\cli\mawe.exe`,
    skill: String.raw`C:\Program Files\MultiAWE\skills\multiawe`,
  }
  const { page, settings } = await openSection(openWorkspace, 'AI集成', { cliPaths })
  await page.waitForURL('**/#/settings/cli')
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const integrations = nav.getByRole('button', { name: 'AI集成' })
  assert.equal(await integrations.getAttribute('aria-current'), 'page')
  const current = await integrations.boundingBox()
  const updates = await nav.getByRole('button', { name: '关于与更新' }).boundingBox()
  assert.ok(updates.y >= current.y + current.height && updates.y < current.y + 2 * current.height)
  const search = nav.getByRole('combobox', { name: '搜索设置' })
  await search.fill('AI集成')
  assert.equal(await nav.getByRole('option').count(), 4)
  assert.match(await nav.getByRole('option').first().innerText(), /Skill 目录/)
  await search.press('Escape')
  for (const [term, path] of [['CLI', cliPaths.path], ['Skill', cliPaths.skill]]) {
    await nav.getByRole('button', { name: '关于与更新' }).click()
    await page.waitForURL('**/#/settings/updates')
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

test('应用内更新可稍后处理，验证失败后可以重试', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '关于与更新', {
    update: { revision: 1, currentVersion: '1.8.0', phase: 'available', version: '1.8.1', notes: '修复示例', downloaded: 0, total: null, detail: null },
    failDownload: true,
  })
  const updates = settings.getByRole('region', { name: '版本与更新' })
  await updates.getByText('当前版本 1.8.0', { exact: true }).waitFor()
  await updates.getByText('修复示例', { exact: true }).waitFor()
  await updates.getByRole('button', { name: '稍后', exact: true }).click()
  await page.waitForURL('**/#/instances')
  const actions = () => page.evaluate(() => window.settingsCalls.filter(call => ['download_update', 'install_update'].includes(call.cmd)))
  assert.deepEqual(await actions(), [])
  await page.getByRole('link', { name: '设置', exact: true }).click()
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '关于与更新', exact: true }).click()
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

test('窄屏在侧栏抽屉切换和搜索设置，取消搜索保留表单草稿，直接打开设置可返回实例列表', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings/instances', viewport: { width: 390, height: 720 }, initialize: installSettingsFixture })
  const settings = page.getByRole('region', { name: '设置', exact: true })
  const toggle = page.getByRole('button', { name: '展开或折叠侧栏' })
  const drawer = page.getByRole('dialog')
  const nav = drawer.getByRole('navigation')
  const appearance = nav.getByRole('button', { name: '常规', exact: true })
  const general = nav.getByRole('button', { name: '实例与网络', exact: true })
  const path = settings.getByLabel('默认资料根目录', { exact: true })
  await path.fill(String.raw`C:\fixture/unsaved`)
  await toggle.click()
  await general.waitFor()
  assert.equal(await general.getAttribute('aria-current'), 'page')

  const search = nav.getByRole('combobox', { name: '搜索设置' })
  await search.fill('代理')
  await nav.getByRole('option', { name: /默认代理/ }).waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  assert.equal(await path.inputValue(), String.raw`C:\fixture\unsaved`)

  await toggle.click()
  await appearance.click()
  const warning = page.getByRole('alertdialog')
  await warning.getByRole('button', { name: '取消' }).click()
  assert.equal(await path.inputValue(), String.raw`C:\fixture\unsaved`)
  await toggle.click()
  await appearance.click()
  await warning.getByRole('button', { name: '放弃更改' }).click()
  await page.waitForURL('**/#/settings')
  await drawer.waitFor({ state: 'hidden' })
  await settings.getByRole('region', { name: '常规', exact: true }).waitFor()
  await toggle.click()
  assert.equal(await appearance.getAttribute('aria-current'), 'page')
  await search.fill('代理')
  await nav.getByRole('option', { name: /默认代理/ }).waitFor()
  await search.press('Enter')
  await page.waitForURL('**/#/settings/instances')
  await drawer.waitFor({ state: 'hidden' })
  await settings.getByRole('region', { name: '实例与网络', exact: true }).waitFor()
  await settings.locator('[data-setting="proxy"][data-located]').waitFor()
  await toggle.click()
  assert.equal(await search.inputValue(), '')
  await drawer.getByRole('button', { name: '返回工作区', exact: true }).click()
  await page.waitForURL('**/#/instances')
  await drawer.waitFor({ state: 'hidden' })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
})

test('settings validate root and proxy, check the proxy, and save native defaults', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '实例与网络', { failSettingsOnce: true })
  const data = settings.getByRole('region', { name: '数据', exact: true })
  await data.getByLabel('默认资料根目录', { exact: true }).fill('')
  assert.deepEqual(await settings.getByRole('heading', { level: 3 }).allTextContents(),
    ['新建实例的默认设置'])
  await settings.getByRole('region', { name: '网络代理', exact: true }).getByRole('radio', { name: '手动指定' }).click()
  await settings.getByLabel('HTTP 代理地址').fill('not a proxy')
  await settings.getByRole('button', { name: '保存设置' }).click()
  await settings.getByText('请选择默认资料位置', { exact: true }).waitFor()
  await assertFieldLayout(settings, 'default-root', '选择默认资料目录')
  await settings.getByText(/^手动代理须为/).waitFor()
  assert.equal(await page.evaluate(() => window.testRequests.some(request => request.action === 'saveSettings')), false)
  await settings.getByRole('button', { name: '选择默认资料目录' }).click()
  await settings.getByLabel('HTTP 代理地址').fill('http://127.0.0.1:7890')
  await settings.getByRole('button', { name: '检查代理' }).click()
  await settings.getByText('http://127.0.0.1:7890 · 代理可用').waitFor()
  await settings.getByRole('button', { name: '保存设置' }).click()
  await settings.getByText('设置保存失败，请重试。', { exact: true }).waitFor()
  await settings.getByRole('button', { name: '保存设置' }).click()
  await page.waitForFunction(() => window.testRequests.some(request => request.action === 'saveSettings'))
  const value = await page.evaluate(() => window.testRequests.find(request => request.action === 'saveSettings').settings)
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
  const language = page.getByRole('combobox', { name: /介面語言/ })
  await language.click()
  await page.getByRole('option', { name: 'English (US)' }).click()
  await page.locator('html[lang="en-US"]').waitFor()
  const settings = page.getByRole('region', { name: 'Settings', exact: true })
  await settings.getByRole('heading', { name: 'Appearance and language', exact: true }).waitFor()
  await settings.getByRole('radio', { name: 'Dark', exact: true }).waitFor()
  const nav = page.getByRole('navigation', { name: 'Settings categories' })
  const search = nav.getByRole('combobox', { name: 'Search settings' })
  await search.fill('proxy')
  await nav.getByRole('option', { name: /Network proxy/ }).waitFor()
  await search.press('Enter')
  await page.waitForURL('**/#/settings/instances')
  const general = settings.getByRole('region', { name: 'Instances and network', exact: true })
  await general.getByLabel('Default data root').fill('')
  await general.getByRole('button', { name: 'Save settings' }).click()
  await general.getByText('Choose a default data location', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testRequests.find(request => request.action === 'saveSettings').settings), {
    defaultRoot: 'C:/fixture', defaultProxy: { mode: 'system', url: '' }, closeBehavior: 'tray', theme: 'dark', locale: 'en-US',
  })
  await nav.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await page.getByRole('button', { name: 'Discard changes' }).click()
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
  const { page, settings } = await openSection(openWorkspace, '实例与网络', { corrupt: true })
  await settings.getByText('配置读取失败').waitFor()
  await settings.getByRole('button', { name: '从备份恢复，保留原文件' }).click()
  await settings.getByLabel('默认资料根目录', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.settingsCalls.filter(call => call.args?.request?.action === 'restore').length), 1)
})

test('窗口行为立即生效，实例设置可撤销，保存成功后才允许继续导航', async ({ openWorkspace }) => {
  const { page, settings } = await openSection(openWorkspace, '常规', { failSettingsOnce: true })
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const instances = nav.getByRole('button', { name: '实例与网络' })
  await instances.click()
  const path = page.getByLabel('默认资料根目录', { exact: true })
  await path.fill('D:/draft')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  assert.equal(await path.inputValue(), 'C:/fixture')
  await path.fill('D:/draft')
  const leave = nav.getByRole('button', { name: '常规', exact: true })
  const submit = page.getByRole('alertdialog').getByRole('button', { name: '保存并继续' })
  await leave.click()
  await submit.click()
  await page.getByText('设置保存失败，请重试。', { exact: true }).waitFor()
  assert.equal(await path.inputValue(), 'D:/draft')
  await leave.click()
  await submit.click()
  await settings.getByRole('radio', { name: '退出管理器' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'saveSettings' && r.settings.closeBehavior === 'exit'))
  await instances.click()
  assert.equal(await path.inputValue(), 'D:/draft')
})
