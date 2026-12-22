import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'
import { assertFieldLayout } from './field-layout.mjs'

function installSettingsFixture(options = {}) {
  const profile = options.saved && {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'openai/gpt-5', provider: 'openai',
    modelId: 'gpt-5', createdAt: 10, temperature: 0.3, timeoutMs: 1500,
  }
  let profiles = profile ? [profile] : []
  let workspace = { directory: null, defaultDirectory: 'C:/fixture/assistant' }
  let tavilyKey = null
  let update = options.update
  let secret = profile ? 'fixture-existing' : null
  let model = profile ? { model: 'openai/gpt-5', configured: true, profileId: profile.id, provider: 'openai' } : { model: '', configured: false }
  const calls = window.settingsCalls = []
  const root = 'http://127.0.0.1:43102'
  const fetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = String(input)
    if (!url.startsWith(root + '/api/assistant')) return fetch(input, init)
    const path = new URL(url).pathname
    const body = init?.body ? JSON.parse(init.body) : {}
    calls.push({ path, body })
    if (path.endsWith('/tavily')) return Response.json({ configured: !!tavilyKey })
    if (init?.method === 'POST') {
      if (options.holdModelChange && body.model === 'gpt-6') await new Promise(resolve => { window.releaseModelChange = resolve })
      model = { ...body, providerId: body.provider, modelId: body.model, model: body.provider + '/' + body.model, configured: true }
    }
    return Response.json(model)
  }
  // Both scripts run at document creation. Handle either initialization order.
  function decorate(internals) {
    if (!internals) return internals
    const invoke = internals.invoke.bind(internals)
    internals.invoke = async (cmd, args) => {
      calls.push({ cmd, args })
      if (update && cmd === 'update_status') return update
      if (update && cmd === 'download_update') {
        const phase = options.failDownload ? 'downloadFailed' : 'ready'
        options.failDownload = false
        update = { ...update, revision: update.revision + 1, phase }
        window.emitDesktopEvent('desktop-update', update)
        return phase === 'ready'
      }
      if (cmd === 'assistant_endpoint') {
        if (options.runtimeUnavailable) throw new Error('助手服务未能启动。')
        return { url: root, token: 'fixture-token' }
      }
      if (cmd === 'assistant_conversation_load') return { snapshot: null, revision: 0 }
      if (cmd === 'assistant_conversation_save') return (args.revision ?? 0) + 1
      if (cmd === 'assistant_profiles_list') return { profiles, activeProfileId: profiles[0]?.id ?? null }
      if (cmd === 'assistant_profile_save') {
        const { apiKey, ...stored } = args.input
        if (apiKey !== undefined) secret = apiKey
        profiles = [stored]
        return stored
      }
      if (cmd === 'assistant_secret_get') return secret
      if (cmd === 'assistant_provider_request') {
        if (args.kind === 'models') return { models: [{ id: 'gpt-5', label: '模型甲' }, { id: 'gpt-6', label: '模型乙 · Café' }] }
        if (args.kind === 'test') return { ok: true }
      }
      if (cmd === 'assistant_tavily_key') {
        if (args?.secret !== undefined) tavilyKey = args.secret
        return { key: tavilyKey, configured: !!tavilyKey }
      }
      if (cmd === 'assistant_workspace_settings') return workspace
      if (cmd === 'assistant_workspace_save') {
        if (args.directory === 'C:/restricted') throw { message: '此位置不能用作助手目录。' }
        workspace = { ...workspace, directory: args.directory }
        return workspace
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

async function openSection(t, section, fixture = {}) {
  const page = await openWorkspace(t, { initialize: installSettingsFixture, fixture })
  if (fixture.corrupt) await page.getByRole('alertdialog').getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '设置', exact: true })
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: section, exact: true }).click()
  return { page, settings: settings.getByRole('region', { name: section, exact: true }) }
}

test('恢复默认设置需要确认，同时恢复常规表单、外观和快捷键，保留实例', async t => {
  const page = await openWorkspace(t, { path: '/settings/environment', theme: 'dark', initialize: () => {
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

test('旧快捷键链接定位到常规，窄屏可通过抽屉搜索更新', async t => {
  const page = await openWorkspace(t, { path: '/settings/shortcuts', viewport: { width: 1318, height: 858 } })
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
  assert.equal(await keys.getByRole('button', { name: /修改.*快捷键/ }).count(), 5)
  await main.getByRole('heading', { name: '常规' }).waitFor()
  await page.setViewportSize({ width: 390, height: 650 })
  await main.getByRole('button', { name: '展开或折叠侧栏' }).click()
  const nav = page.getByRole('dialog').getByRole('navigation')
  const filter = nav.getByRole('combobox', { name: '搜索设置' })
  await filter.fill('更新')
  await filter.press('Enter')
  await page.waitForURL('**/#/settings/updates')
  await main.getByRole('heading', { name: '关于与更新' }).waitFor()
  assert.equal((await main.boundingBox()).y, titleBar.y + titleBar.height)
  assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth))
})

test('应用内更新可稍后处理，验证失败后可以重试', async t => {
  const { page, settings } = await openSection(t, '关于与更新', {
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

test('窄屏在侧栏抽屉切换和搜索设置，取消搜索保留表单草稿，直接打开设置可返回实例列表', async t => {
  const page = await openWorkspace(t, { path: '/settings/instances', viewport: { width: 390, height: 720 }, initialize: installSettingsFixture })
  const settings = page.getByRole('region', { name: '设置', exact: true })
  const toggle = page.getByRole('button', { name: '展开或折叠侧栏' })
  const drawer = page.getByRole('dialog')
  const nav = drawer.getByRole('navigation')
  const appearance = nav.getByRole('button', { name: '常规', exact: true })
  const general = nav.getByRole('button', { name: '实例与网络', exact: true })
  const path = settings.getByLabel('默认资料根目录', { exact: true })
  await path.fill('C:/fixture/unsaved')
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
  assert.equal(await path.inputValue(), 'C:/fixture/unsaved')

  await toggle.click()
  await appearance.click()
  const warning = page.getByRole('alertdialog')
  await warning.getByRole('button', { name: '取消' }).click()
  assert.equal(await path.inputValue(), 'C:/fixture/unsaved')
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

test('助手设置可在启动聊天服务前保存配置，工具栏入口聚焦供应商名称', async t => {
  const page = await openWorkspace(t, { path: '/settings/assistant', initialize: installSettingsFixture, fixture: { holdModelChange: true } })
  const settings = page.getByRole('region', { name: '设置', exact: true })
  const assistant = settings.getByRole('region', { name: '助手', exact: true })
  const provider = assistant.getByRole('region', { name: '供应商', exact: true }).getByRole('textbox', { name: '供应商名称' })
  const model = assistant.getByRole('region', { name: '模型', exact: true })
  const data = assistant.getByRole('region', { name: '文件与命令', exact: true })
  await data.getByRole('textbox', { name: '助手目录', exact: true }).waitFor()
  await provider.waitFor()
  await assistant.locator('summary').filter({ hasText: 'Tavily' }).click()
  await assistant.getByLabel('Tavily API 密钥', { exact: true }).waitFor()
  await provider.fill('openai')
  await assistant.getByLabel('API 密钥', { exact: true }).fill('fixture-key')
  await model.getByLabel('默认模型', { exact: true }).fill('gpt-5')
  await model.getByRole('button', { name: '保存配置' }).click()
  await model.getByText('配置已保存', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.settingsCalls.some(call =>
    call.cmd === 'assistant_endpoint' || call.cmd === 'assistant_conversation_load' || call.path)), false)
  const back = page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '返回工作区', exact: true })
  await back.click()
  await page.getByRole('link', { name: '助手', exact: true }).click()
  await page.waitForURL('**/#/assistant')
  await page.waitForFunction(() => window.settingsCalls.some(call => call.path === '/api/assistant' && call.body.model === 'gpt-5'))
  await page.locator('#page-actions').getByRole('button', { name: '供应商和模型', exact: true }).click()
  await provider.and(page.locator(':focus')).waitFor()
  await page.waitForURL('**/#/settings/assistant')
  assert.equal(await assistant.getByText('当前模型', { exact: true }).count(), 0)
  await model.getByLabel('默认模型', { exact: true }).fill('gpt-6')
  await model.getByRole('button', { name: '保存配置' }).click()
  await model.getByText('配置已保存', { exact: true }).waitFor()
  await page.waitForFunction(() => typeof window.releaseModelChange === 'function')
  await page.evaluate(() => window.releaseModelChange())
  await back.click()
  await page.waitForURL('**/#/assistant')
  await page.getByRole('region', { name: 'MultiAWE 助手对话' }).waitFor()
})

test('settings validate root and proxy, check the proxy, and save native defaults', async t => {
  const { page, settings } = await openSection(t, '实例与网络', { failSettingsOnce: true })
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

test('display language updates navigation, settings search, and native configuration', async t => {
  const page = await openWorkspace(t, { locale: 'zh-TW', theme: 'dark' })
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
  await page.getByRole('link', { name: 'Assistant', exact: true }).waitFor()
  await page.getByText('2 instances · 0 running', { exact: true }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Skip to content', exact: true }).count(), 1)
  await page.getByRole('link', { name: '测试 A', exact: true }).waitFor()
})

test('browser display language survives a reload and can switch back to simplified Chinese', async t => {
  const page = await openWorkspace(t, { desktop: false, viewport: { width: 390, height: 720 } })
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

test('a corrupt native configuration can be restored from its backup in settings', async t => {
  const { page, settings } = await openSection(t, '实例与网络', { corrupt: true })
  await settings.getByText('配置读取失败').waitFor()
  await settings.getByRole('button', { name: '从备份恢复，保留原文件' }).click()
  await settings.getByLabel('默认资料根目录', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.settingsCalls.filter(call => call.args?.request?.action === 'restore').length), 1)
})

test('助手配置窄栏内不溢出，搜索能展开两层并定位请求设置', async t => {
  const { page, settings } = await openSection(t, '助手', { saved: true })
  await page.setViewportSize({ width: 782, height: 720 })
  await page.getByRole('separator', { name: '调整侧边栏尺寸' }).press('End')
  const provider = settings.locator('summary').filter({ hasText: 'openai/gpt-5' })
  const runtime = settings.locator('summary').filter({ hasText: '请求与重试设置' })
  await provider.press('Enter')
  await runtime.click()
  await provider.press('Enter')
  const search = page.getByRole('combobox', { name: '搜索设置' })
  await search.fill('失败重试次数')
  await search.press('Enter')
  await settings.getByRole('spinbutton', { name: '请求超时（秒）' }).and(page.locator(':focus')).waitFor()
  await settings.getByRole('textbox', { name: '供应商名称' }).fill('openai-demo')
  await provider.getByText('有未保存的更改').waitFor()
  const box = await settings.locator('[data-setting="provider"]').boundingBox()
  const input = await settings.getByRole('textbox', { name: '供应商名称' }).boundingBox()
  assert.ok(input.x + input.width <= box.x + box.width + 1)
  assert.ok(await settings.evaluate(el => el.scrollWidth <= el.clientWidth))
})

test('assistant directory preserves rejected input, supports browsing and restoring the default', async t => {
  const { settings } = await openSection(t, '助手')
  const input = settings.getByRole('textbox', { name: '助手目录', exact: true })
  await input.fill('C:/restricted')
  await settings.getByRole('button', { name: '保存目录' }).click()
  await settings.getByText('此位置不能用作助手目录。').waitFor()
  await assertFieldLayout(settings, 'assistant-workspace-directory', '选择助手目录')
  assert.equal(await input.inputValue(), 'C:/restricted')
  await settings.getByRole('button', { name: '选择助手目录' }).click()
  await settings.getByRole('button', { name: '保存目录' }).click()
  await settings.getByText('助手目录已保存，重启 MultiAWE 后生效。').waitFor()
  assert.equal(await input.inputValue(), 'C:/fixture/chosen')
  await settings.getByRole('button', { name: '恢复默认' }).click()
  await input.and(settings.locator('[value="C:/fixture/assistant"]')).waitFor()
})

test('assistant provider validates, searches the catalog, tests and enables a model, and manages its search key', async t => {
  const { page, settings } = await openSection(t, '助手', { runtimeUnavailable: true })
  await settings.getByRole('button', { name: '测试连接' }).click()
  await settings.getByText('请填写由字母、数字和连字符组成的供应商名称。').waitFor()
  await settings.getByText('请输入供应商提供的模型 ID。').waitFor()
  await settings.getByRole('textbox', { name: '供应商名称' }).fill('OpenAI')
  const provider = settings.getByRole('region', { name: '供应商', exact: true })
  const model = settings.getByRole('region', { name: '模型', exact: true })
  assert.deepEqual(await provider.getByText(/^(API 地址|接口格式|API 密钥)$/).allTextContents(),
    ['API 地址', '接口格式', 'API 密钥'])
  const protocol = provider.getByRole('radiogroup', { name: '接口格式' })
  assert.equal(await protocol.getByRole('radio').count(), 3)
  assert.equal(await protocol.getByRole('radio', { name: 'Responses', exact: true }).isChecked(), true)
  assert.equal(await settings.getByText('当前模型', { exact: true }).count(), 0)
  assert.equal(await settings.getByText('打开助手', { exact: true }).count(), 0)
  await settings.getByLabel('API 密钥', { exact: true }).fill(' fixture-key ')
  await model.getByRole('button', { name: '获取模型', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '选择默认模型' })
  const search = picker.getByLabel('搜索模型')
  await search.fill('gpt-6')
  await picker.getByRole('option', { name: /模型乙/ }).waitFor()
  await search.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  const modelChoice = settings.getByLabel('默认模型', { exact: true })
  assert.equal(await modelChoice.getAttribute('aria-invalid'), 'true')
  await modelChoice.click()
  await search.fill('cafe')
  await picker.getByRole('option', { name: /模型乙/ }).waitFor()
  await search.press('Enter')
  await picker.waitFor({ state: 'hidden', timeout: 4000 })
  await settings.getByRole('button', { name: '测试连接' }).click()
  await settings.getByText('连接验证通过').waitFor()
  const payload = await page.evaluate(() => window.settingsCalls.find(call => call.cmd === 'assistant_provider_request' && call.args.kind === 'test').args.request)
  assert.deepEqual([payload.provider, payload.model, payload.api, payload.apiKey], ['openai', 'gpt-6', 'responses', 'fixture-key'])
  await settings.getByRole('button', { name: '保存配置' }).click()
  await settings.getByText('配置已保存', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.settingsCalls.find(call => call.cmd === 'assistant_profile_save').args.input.api), 'responses')
  assert.equal(await settings.getByRole('textbox', { name: '供应商名称' }).inputValue(), 'openai')
  assert.equal(await settings.getByLabel('API 密钥', { exact: true }).inputValue(), '')
  const searchKey = settings.getByLabel('Tavily API 密钥', { exact: true })
  await settings.locator('summary').filter({ hasText: 'Tavily' }).click()
  await searchKey.fill(' search-fixture ')
  await settings.getByRole('button', { name: '保存密钥' }).click()
  await settings.getByText('已配置 Tavily API 密钥', { exact: true }).waitFor()
  assert.equal(await searchKey.inputValue(), '')
  const clear = settings.getByRole('button', { name: '清除已保存密钥' })
  await clear.click()
  await settings.getByText('尚未配置 Tavily API 密钥', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.settingsCalls
    .filter(call => call.cmd === 'assistant_tavily_key' && call.args?.secret !== undefined)
    .map(call => call.args.secret)), ['search-fixture', ''])
  assert.equal(await page.evaluate(() => window.settingsCalls.some(call => call.cmd === 'assistant_endpoint' || call.path)), false)
})

test('saved provider credentials stay on their endpoint and legacy parameters remain editable', async t => {
  const { page, settings } = await openSection(t, '助手', { saved: true })
  await settings.locator('summary').filter({ hasText: 'openai/gpt-5' }).click()
  await settings.getByText('已有兼容参数').waitFor()
  await settings.getByRole('radiogroup', { name: '推理强度' }).waitFor()
  for (const name of ['请求超时（秒）', '失败重试次数', '最大工具步骤']) {
    await settings.getByRole('spinbutton', { name, exact: true }).waitFor()
  }
  assert.equal(await settings.getByLabel('请求超时（秒）').inputValue(), '1.5')
  await settings.getByRole('button', { name: '测试连接' }).click()
  await settings.getByText('连接验证通过').waitFor()
  await settings.getByRole('button', { name: '清除兼容参数' }).click()
  await settings.getByLabel('API 地址', { exact: true }).fill('https://example.test/v1/')
  await settings.getByRole('button', { name: '测试连接' }).click()
  await settings.getByText('连接验证通过').waitFor()
  const requests = await page.evaluate(() => window.settingsCalls
    .filter(call => call.cmd === 'assistant_provider_request' && call.args.kind === 'test').map(call => call.args.request))
  assert.deepEqual(requests.map(value => [value.apiKey, value.temperature, value.timeoutMs]), [
    ['fixture-existing', 0.3, 1500], [undefined, undefined, 1500],
  ])
  await settings.getByRole('radio', { name: 'Chat Completions', exact: true }).click()
  await settings.getByRole('button', { name: '保存配置' }).click()
  await page.waitForFunction(() => window.settingsCalls.some(call => call.cmd === 'assistant_profile_save'))
  const saved = await page.evaluate(() => window.settingsCalls.find(call => call.cmd === 'assistant_profile_save').args.input)
  assert.equal(saved.apiKey, '')
  assert.equal(saved.api, 'chat')
  const categories = page.getByRole('navigation', { name: '设置分类' })
  await categories.getByRole('button', { name: '常规', exact: true }).click()
  await categories.getByRole('button', { name: '助手', exact: true }).click()
  await settings.locator('summary').filter({ hasText: 'openai/gpt-5' }).click()
  const chat = settings.getByRole('radio', { name: 'Chat Completions', exact: true })
  await chat.waitFor()
  assert.equal(await chat.isChecked(), true)
})

test('窗口行为立即生效，实例设置可撤销，保存成功后才允许继续导航', async t => {
  const { page, settings } = await openSection(t, '常规', { failSettingsOnce: true })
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

test('搜索可展开助手配置，未保存的凭据不会随切页自动提交', async t => {
  const { page, settings } = await openSection(t, '助手', { saved: true })
  const nav = page.getByRole('navigation', { name: '设置分类' })
  const search = nav.getByRole('combobox')
  await search.fill('API 地址')
  await search.press('Enter')
  await settings.locator('[data-setting="provider"][data-located]').waitFor()
  const key = settings.getByLabel('API 密钥', { exact: true })
  await key.fill('fixture')
  await page.keyboard.press('Control+i')
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click()
  assert.equal(await key.inputValue(), 'fixture')
  await nav.getByRole('button', { name: '返回工作区' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃更改' }).click()
  await page.waitForURL('**/#/instances')
  assert.equal(await page.evaluate(() => window.settingsCalls.some(call => call.cmd === 'assistant_profile_save')), false)
})
