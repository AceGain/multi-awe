import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

test('工作区和设置共用品牌右侧的标题栏开关，点击区域与原生标题栏对齐', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const bar = page.locator('.window-titlebar')
  const toggle = page.getByRole('button', { name: '展开或折叠侧栏' })
  const title = bar.getByText('MultiAWE', { exact: true })
  assert.equal(await title.evaluate(el => getComputedStyle(el).fontSize), '14px')
  const sizes = await bar.locator('button img, button svg').evaluateAll(icons => icons.map(icon => {
    const { width, height } = icon.getBoundingClientRect()
    return [width, height]
  }))
  assert.deepEqual(sizes, [[20, 20], [14, 14], [14, 14], [14, 14], [14, 14]])
  const brand = await title.boundingBox()
  const button = await toggle.boundingBox()
  assert.equal(button.x, brand.x + brand.width)
  assert.equal(button.y, brand.y)
  assert.equal(button.height, brand.height)
  assert.deepEqual(await page.evaluate(() => window.titlebarBounds.sidebar),
    [Math.round(button.x), Math.round(button.x + button.width)])
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('Control+,')
  await page.getByRole('navigation', { name: '设置分类' }).waitFor()
  assert.deepEqual(await toggle.boundingBox(), button)
  await toggle.click()
  await page.getByRole('combobox', { name: '搜索设置' }).waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
})

test('桌面标题栏随系统状态切换还原按钮，工作区保持在可视范围内', async ({ openWorkspace }) => {
  const page = await openWorkspace({ viewport: { width: 720, height: 520 } })
  const maximize = page.getByRole('button', { name: '最大化窗口' })
  const restore = page.getByRole('button', { name: '还原窗口' })
  await maximize.press('Enter')
  await restore.waitFor()
  await page.evaluate(() => window.testWindowResize(false))
  await maximize.waitFor()

  const titleBar = await page.locator('.window-titlebar').boundingBox()
  const footer = await page.locator('.workspace-content footer').boundingBox()
  assert.equal(titleBar.y, 0)
  assert.ok(footer.y + footer.height <= 520)

  await page.keyboard.press('Control+,')
  await page.waitForURL('**/#/settings')
  const settings = page.locator('#main-content').getByRole('region', { name: '设置', exact: true })
  await settings.waitFor()
  const content = await settings.boundingBox()
  assert.ok(content.y >= titleBar.y + titleBar.height)
  assert.equal(await page.getByRole('dialog', { name: '设置', exact: true }).count(), 0)
})

function backgroundAlpha(locator) {
  return locator.evaluate(element => {
    const context = document.createElement('canvas').getContext('2d')
    context.fillStyle = getComputedStyle(element).backgroundColor
    context.fillRect(0, 0, 1, 1)
    return context.getImageData(0, 0, 1, 1).data[3]
  })
}

async function enableTransparency(page) {
  const cdp = await page.context().newCDPSession(page)
  const emulate = value => cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value }],
  })
  await emulate('no-preference')
  return emulate
}

test('Mica 只显示在标题栏和面板间隙，并遵循窗口焦点和系统偏好', async ({ openWorkspace }) => {
  const page = await openWorkspace({ theme: 'light', mica: true })
  const emulateTransparency = await enableTransparency(page)
  const titleBar = page.locator('.window-titlebar[data-mica="true"]')
  const shell = page.locator('.desktop-shell')
  await titleBar.waitFor()
  const checkBackdrop = async alpha => {
    assert.equal(await backgroundAlpha(shell), alpha)
    assert.equal(await backgroundAlpha(titleBar), alpha)
  }
  await checkBackdrop(0)
  for (const selector of ['.window-titlebar', '.astryx-app-shell-sidenav', '.workspace-content']) {
    const layer = page.locator(selector)
    if (selector !== '.window-titlebar') assert.equal(await backgroundAlpha(layer), 255)
    const coveringParent = await layer.evaluate(element => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        if (getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)') return node.className || node.tagName
      }
      return null
    })
    assert.equal(coveringParent, null, selector)
  }

  await page.evaluate(() => window.emitDesktopEvent('tauri://blur'))
  await titleBar.and(page.locator('[data-focused="false"]')).waitFor()
  await checkBackdrop(255)

  await page.evaluate(() => window.emitDesktopEvent('tauri://focus'))
  await titleBar.and(page.locator('[data-focused="true"]')).waitFor()
  await checkBackdrop(0)
  await emulateTransparency('reduce')
  await checkBackdrop(255)

  await emulateTransparency('no-preference')
  await page.emulateMedia({ forcedColors: 'active' })
  await checkBackdrop(255)
})

test('Mica 跟随应用主题，系统不支持时保留不透明背景', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings', theme: 'light', mica: true })
  await enableTransparency(page)
  const themes = page.getByRole('radiogroup', { name: '界面主题' })
  await page.waitForFunction(() => window.micaTheme === 'light')
  await themes.getByText('深色', { exact: true }).click()
  await page.waitForFunction(() => window.micaTheme === 'dark')
  assert.equal(await backgroundAlpha(page.locator('.desktop-shell')), 0)
  await themes.getByText('系统', { exact: true }).click()
  await page.waitForFunction(() => window.micaTheme === null)

  const fallback = await openWorkspace({ mica: false })
  await enableTransparency(fallback)
  await fallback.waitForFunction(() => window.micaTheme === null)
  assert.equal(await backgroundAlpha(fallback.locator('.desktop-shell')), 255)
  assert.equal(await backgroundAlpha(fallback.locator('.window-titlebar')), 255)
})

test('导出弹窗按整窗居中，遮罩覆盖标题栏并在关闭后消失', async ({ openWorkspace }) => {
  for (const [theme, alpha, width, height] of [['light', 0.3, 1100, 760], ['dark', 0.45, 720, 520]]) {
    const page = await openWorkspace({
      path: '/instances/11111111-1111-4111-8111-111111111111', theme, mica: true, viewport: { width, height },
    })
    await enableTransparency(page)
    await page.getByRole('button', { name: '导出', exact: true }).click()
    const dialog = page.locator('dialog:modal')
    await dialog.waitFor()
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(anim => anim.finished)))
    await page.waitForFunction(() => getComputedStyle(document.body, '::after').opacity === '1')
    const scrim = await page.evaluate(() => {
      const style = getComputedStyle(document.body, '::after')
      return [style.inset, style.width, style.height, style.backgroundColor, style.backdropFilter, style.pointerEvents]
    })
    assert.deepEqual(scrim, ['0px', width + 'px', height + 'px', 'rgba(0, 0, 0, ' + alpha + ')', 'blur(2px)', 'none'])
    assert.equal(await dialog.evaluate(el => getComputedStyle(el, '::backdrop').backgroundColor), 'rgba(0, 0, 0, 0)')
    const bounds = await dialog.boundingBox()
    const title = await page.locator('.window-titlebar').boundingBox()
    assert.ok(bounds.y >= title.height)
    assert.ok(Math.abs(bounds.y + bounds.height / 2 - height / 2) < 1)
    assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) < 1)
    const path = await dialog.locator('#export-path-help').boundingBox()
    const form = await page.locator('#instance-export-form').boundingBox()
    assert.ok(path.y + path.height <= form.y + form.height)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => getComputedStyle(document.body, '::after').visibility === 'hidden')
  }
})

test('窄窗抽屉避开标题栏，减少透明度和动态效果时使用静态遮罩', async ({ openWorkspace }) => {
  const page = await openWorkspace({ viewport: { width: 720, height: 520 } })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-reduced-motion', value: 'reduce' },
      { name: 'prefers-reduced-transparency', value: 'reduce' },
    ],
  })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.keyboard.press('Control+b')
  const drawer = await page.getByRole('dialog').boundingBox()
  const title = await page.locator('.window-titlebar').boundingBox()
  assert.equal(drawer.y, title.height)
  assert.equal(drawer.y + drawer.height, 520)
  assert.deepEqual(await page.evaluate(() => {
    const style = getComputedStyle(document.body, '::after')
    return [style.height, style.backdropFilter, style.transitionDuration, style.opacity]
  }), ['520px', 'none', '0s', '1'])
})

test('侧栏仅悬浮显示快捷键，实例菜单替换运行状态点', async ({ openWorkspace }) => {
  const page = await openWorkspace({ runtimes: [{ id: '11111111-1111-4111-8111-111111111111', state: 'running', visible: true }] })
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  await nav.getByRole('link', { name: '测试 A' }).waitFor()
  for (const [role, name, combo] of [
    ['button', '新增实例', 'Ctrl+N'], ['button', '搜索', 'Ctrl+K'],
    ['link', '实例', 'Ctrl+I'], ['link', '设置', 'Ctrl+,'],
  ]) {
    const item = nav.getByRole(role, { name, exact: true })
    const hint = item.getByText(combo, { exact: true })
    assert.equal(await hint.isVisible(), false)
    await item.hover()
    await hint.waitFor()
  }
  const running = nav.locator('.instance-nav-row').filter({ has: page.getByRole('link', { name: '测试 A' }) })
  const stopped = nav.locator('.instance-nav-row').filter({ has: page.getByRole('link', { name: '测试 B' }) })
  const away = nav.getByRole('link', { name: '实例', exact: true })
  await running.locator('.instance-nav-status').waitFor()
  assert.equal(await stopped.locator('.instance-nav-status').count(), 0)
  for (const row of [running, stopped]) {
    const idleDotState = row === running ? 'visible' : 'detached'
    await row.hover()
    assert.equal(await row.locator('.instance-nav-status').isVisible(), false)
    await row.getByRole('button').click()
    await page.getByRole('menuitem', { name: '编辑配置' }).waitFor()
    await page.mouse.move(900, 40)
    await row.locator('.instance-nav-status').waitFor({ state: idleDotState })
    await page.keyboard.press('Escape')
    await row.locator('.instance-nav-status').waitFor({ state: idleDotState, timeout: 2000 })
  }
  for (const [state, label] of [['starting', '启动中'], ['stopping', '停止中'], ['error', '启动失败'], ['unknown', '状态待确认'], ['running', '后台运行']]) {
    await page.evaluate(state => window.testRuntime({ profiles: [{ id: '11111111-1111-4111-8111-111111111111', state, visible: false }] }), state)
    await away.hover()
    const dot = running.getByRole('img', { name: label, exact: true })
    await dot.waitFor()
    await running.getByRole('link').click()
    assert.equal(await dot.isVisible(), false)
    await away.hover()
    await dot.waitFor()
  }
})

test('侧栏的溢出菜单和右键菜单互相切换，操作作用于当前实例', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  const firstProfile = nav.getByRole('link', { name: '测试 A', exact: true })
  const secondProfile = nav.getByRole('link', { name: '测试 B', exact: true })
  const firstOverflow = nav.getByRole('button', { name: '测试 A操作', exact: true })
  const menu = page.getByRole('menu')

  await firstProfile.hover()
  await firstOverflow.click()
  await menu.waitFor()

  await firstProfile.click({ button: 'right', position: { x: 12, y: 12 } })
  assert.equal(await menu.count(), 1)
  assert.equal(await firstOverflow.getAttribute('aria-expanded'), 'false')

  await firstOverflow.click()
  assert.equal(await menu.count(), 1)
  assert.equal(await firstOverflow.getAttribute('aria-expanded'), 'true')

  await secondProfile.click({ button: 'right', position: { x: 12, y: 12 } })
  assert.equal(await menu.count(), 1)
  assert.equal(await firstOverflow.getAttribute('aria-expanded'), 'false')

  await menu.getByRole('menuitem', { name: '打开资料目录' }).click()
  await menu.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.testRequests.some(request =>
    request.action === 'openFolder' && request.id === '22222222-2222-4222-8222-222222222222'))
})

test('长实例名在窄侧栏内截断，状态点和操作按钮保持在行内', async ({ openWorkspace }) => {
  const profiles = [
    ['11111111-1111-4111-8111-111111111111', 'chatgpt', 'GPT A'],
    ['22222222-2222-4222-8222-222222222222', 'antigravity', 'AGY Origin'],
    ['33333333-3333-4333-8333-333333333333', 'antigravity', 'Antigravity Credential Verification'],
    ['44444444-4444-4444-8444-444444444444', 'claude', 'Claude Origin'],
    ['55555555-5555-4555-8555-555555555555', 'claude', 'Claude Credential Verification'],
  ].map(([id, app, name]) => ({
    id, app, name, note: '', color: '#be185d', source: 'managed',
    root: 'C:/fixture/' + id, proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01',
  }))
  for (const width of [336, 220]) {
    const page = await openWorkspace({
      profiles,
      path: '/instances/' + profiles[1].id,
      runtimes: profiles.map(profile => ({ id: profile.id, state: 'running', visible: true })),
    })
    const nav = page.getByRole('navigation', { name: '工作空间导航' })
    const handle = page.getByRole('separator', { name: '调整侧边栏尺寸' })
    await nav.getByRole('link', { name: 'AGY Origin', exact: true }).waitFor()
    const bounds = await handle.boundingBox()
    const currentWidth = (await nav.boundingBox()).width
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    if (width < currentWidth) {
      await handle.press('Home')
    } else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + width - currentWidth, y, { steps: 5 })
      await page.mouse.up()
    }
    await page.mouse.move(900, 40)
    const navBounds = await nav.boundingBox()
    assert.ok(Math.abs(navBounds.width - width) <= 1, `Expected sidebar width ${width}, got ${navBounds.width}`)
    for (const profile of profiles) {
      const row = nav.locator('.instance-nav-row').filter({ has: page.getByRole('link', { name: profile.name, exact: true }) })
      const rowBounds = await row.boundingBox()
      const dotBounds = await row.locator('.instance-nav-status').boundingBox()
      assert.ok(rowBounds.x + rowBounds.width <= navBounds.x + navBounds.width,
        `${profile.name} row overflows the ${width}px sidebar`)
      assert.ok(dotBounds.x + dotBounds.width <= navBounds.x + navBounds.width,
        `${profile.name} status overflows the ${width}px sidebar`)
      const statusIsUncovered = await page.evaluate(({ x, y, name }) => {
        const row = document.elementFromPoint(x, y)?.closest('.instance-nav-row')
        return row?.querySelector('a')?.getAttribute('aria-label') === name
      }, { x: dotBounds.x + dotBounds.width / 2, y: dotBounds.y + dotBounds.height / 2, name: profile.name })
      assert.ok(statusIsUncovered, `${profile.name} status is covered at ${width}px`)
      if (width === 220 && profile.name.endsWith('Credential Verification')) {
        const labelIsTruncated = await row.getByRole('link').evaluate(link =>
          [...link.querySelectorAll('*')].some(node =>
            getComputedStyle(node).textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth))
        assert.ok(labelIsTruncated, `${profile.name} should truncate at ${width}px`)
      }
      await row.hover()
      const menuBounds = await row.getByRole('button').boundingBox()
      assert.ok(menuBounds.x + menuBounds.width <= navBounds.x + navBounds.width,
        `${profile.name} menu overflows the ${width}px sidebar`)
      await page.mouse.move(900, 40)
    }
  }
})

for (const theme of ['light', 'dark']) {
  test(`侧栏状态点与实例列表和详情徽章一致（${theme}）`, async ({ openWorkspace }) => {
    const id = '11111111-1111-4111-8111-111111111111'
    const page = await openWorkspace({ theme })
    const sidebarRow = page.locator('.instance-nav-row').filter({ has: page.getByRole('link', { name: '测试 A', exact: true }) })
    const link = sidebarRow.getByRole('link')
    const card = page.locator(`[data-profile-id="${id}"]`)
    await card.locator('[data-runtime-state="stopped"]').waitFor()
    for (const view of [card, page.locator('header').filter({ has: page.getByRole('heading', { name: '测试 A', exact: true }) })]) {
      if (view !== card) {
        await link.click()
        await page.mouse.move(900, 40)
      }
      for (const [state, label] of [['starting', '启动中'], ['running', '运行中'], ['running', '后台运行'],
        ['stopping', '停止中'], ['stopped', '未运行'], ['error', '启动失败'], ['unknown', '状态待确认']]) {
        await page.evaluate(runtime => window.testRuntime({ profiles: [runtime] }), { id, state, visible: label === '运行中' })
        const badge = view.locator(`[data-runtime-state="${state}"]`).filter({ hasText: label })
        await badge.waitFor()
        assert.equal(await link.getAttribute('aria-description'), label)
        if (state === 'stopped') {
          assert.equal(await sidebarRow.locator('.instance-nav-status').count(), 0)
          continue
        }
        const dot = sidebarRow.getByRole('img', { name: label, exact: true })
        await dot.waitFor()
        assert.equal(await dot.getAttribute('data-runtime-state'), state)
        const fill = el => getComputedStyle(el).backgroundColor
        assert.equal(await dot.evaluate(fill), await badge.evaluate(fill))
      }
    }
  })
}

test('导航快捷键可重新录制、检测冲突、跨刷新使用和恢复默认', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  const settings = page.getByRole('region', { name: '设置', exact: true })
  const categories = page.getByRole('navigation', { name: '设置分类' })
  const back = categories.getByRole('button', { name: '返回工作区', exact: true })
  const shortcuts = settings.getByRole('region', { name: '快捷键', exact: true })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.keyboard.press('Control+i')
  await page.waitForURL('**/#/instances')
  await page.keyboard.press('Control+,')
  await page.waitForURL('**/#/settings')
  const search = categories.getByRole('combobox', { name: '搜索设置' })
  const edit = name => shortcuts.getByRole('button', { name: '修改“' + name + '”的快捷键', exact: true })
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: '保存', exact: true })
  const reset = shortcuts.getByRole('button', { name: '恢复默认快捷键' })
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('multi-awe.navigation-shortcuts')))
  assert.equal(await shortcuts.isVisible(), false)
  await search.fill('ctrl k')
  await categories.getByRole('option', { name: /搜索实例和页面/ }).click()
  await page.waitForURL('**/#/settings/shortcuts')
  await shortcuts.locator('[data-setting="key-search"][data-located]').waitFor()
  await edit('搜索实例和页面').hover()
  await page.getByRole('tooltip').filter({ hasText: '修改快捷键' }).waitFor()
  await edit('新增实例').click({ trial: true })
  await edit('搜索实例和页面').click()
  await page.keyboard.press('Control+b')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await save.isDisabled(), true)
  await page.keyboard.press('Control+n')
  assert.equal(await save.isDisabled(), true)
  await page.keyboard.press('Alt+Shift+j')
  assert.equal(await save.isEnabled(), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await stored(), null)
  await search.fill('不存在的命令')
  await categories.getByText('没有找到匹配的设置').waitFor()
  await search.clear()
  const bindings = [['新增实例', 'n'], ['搜索实例和页面', 'k'], ['打开实例列表', 'l'], ['打开设置', 's']]
  for (const [name, key] of bindings) {
    await edit(name).click()
    await dialog.waitFor()
    await page.keyboard.press('Alt+Shift+' + key)
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(Object.values(await stored()).includes('Alt+Shift+' + key.toUpperCase()))
  }
  await page.reload()
  await search.waitFor()
  assert.equal((await stored()).search, 'Alt+Shift+K')
  await back.click()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.keyboard.press('Control+k')
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.keyboard.press('Alt+Shift+n')
  await page.getByRole('textbox', { name: '实例名称' }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+Shift+k')
  await page.getByRole('dialog', { name: '搜索', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+Shift+l')
  await page.waitForURL('**/#/instances')
  await nav.getByRole('button', { name: '搜索', exact: true }).hover()
  await nav.getByText('Alt+Shift+K', { exact: true }).waitFor()
  await page.keyboard.press('Alt+Shift+s')
  await page.waitForURL('**/#/settings')
  await categories.getByRole('button', { name: '快捷键', exact: true }).click()
  await reset.click()
  await page.getByRole('alertdialog').getByRole('button', { name: '恢复', exact: true }).click()
  assert.equal((await stored()).search, 'Control+K')
  assert.equal(await reset.isDisabled(), true)
  await back.click()
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog', { name: '搜索', exact: true }).waitFor()
})

test('旧版快捷键配置保留自定义组合并补上设置入口', async ({ openWorkspace }) => {
  const page = await openWorkspace({ initialize: () => {
    localStorage.setItem('multi-awe.navigation-shortcuts', JSON.stringify({
      create: 'Control+I', search: 'Alt+K', assistant: 'Control+1', instances: 'Control+2',
    }))
  } })
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  for (const [role, name, keys] of [
    ['button', '新增实例', 'Control+I'], ['button', '搜索', 'Alt+K'],
    ['link', '实例', 'Control+2'], ['link', '设置', 'Control+,'],
  ]) assert.equal(await nav.getByRole(role, { name, exact: true }).getAttribute('aria-keyshortcuts'), keys)
})

test('已退役的助手深链接返回实例列表', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/Assistant/', desktop: false })
  await page.waitForURL('**/#/instances')
  assert.equal(await page.getByRole('link', { name: '助手', exact: true }).count(), 0)
})

test('命令搜索按名称、备注匹配重音和全角字符', async ({ openWorkspace }) => {
  const page = await openWorkspace({ profiles: [{
    id: '11111111-1111-4111-8111-111111111111', name: 'Café', app: 'chatgpt', note: '部署Ａ',
    color: '#be185d', source: 'managed', root: 'C:/fixture/cafe', proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01T00:00:00Z',
  }] })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.keyboard.press('Control+k')
  const dialog = page.getByRole('dialog', { name: '搜索', exact: true })
  for (const query of ['cafe', '部署a']) {
    await dialog.getByRole('combobox').fill(query)
    await dialog.getByRole('option', { name: 'Café', exact: true }).waitFor({ timeout: 3000 })
  }
})

test('侧栏中的编辑器在本机移除对应实例后关闭', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const profile = page.getByRole('navigation', { name: '工作空间导航' }).getByRole('link', { name: '测试 A' })
  await profile.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '编辑配置' }).click()
  const editor = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: '实例名称' }) })
  await editor.waitFor()
  await page.evaluate(async () => {
    await window.__TAURI_INTERNALS__.invoke('engine_request', { request: { action: 'removeProfile', id: '11111111-1111-4111-8111-111111111111' } })
    window.testRuntime({})
  })
  await editor.waitFor({ state: 'detached', timeout: 3000 })
  assert.equal(await page.getByRole('link', { name: '测试 A' }).count(), 0)
})

test('neutral follows the existing theme setting through navigation and reload', async ({ openWorkspace }) => {
  const page = await openWorkspace({ desktop: false })
  const list = page.getByRole('region', { name: '实例列表' })
  await list.waitFor()
  assert.equal(await list.getByRole('button', { name: '新建实例' }).isDisabled(), true)
  const settingsLink = page.getByRole('link', { name: '设置', exact: true })
  await settingsLink.click()
  await page.waitForURL('**/#/settings')
  await page.getByRole('heading', { name: '设置', level: 1, exact: true }).waitFor()
  const categories = page.getByRole('navigation', { name: '设置分类' })
  assert.equal(await categories.getByRole('button', { name: '常规', exact: true }).getAttribute('aria-current'), 'page')
  const settings = page.locator('#main-content').getByRole('region', { name: '设置', exact: true })
  await settings.getByText('深色', { exact: true }).click()
  const themes = settings.getByRole('radiogroup', { name: '界面主题' })
  assert.deepEqual(await themes.getByRole('radio').evaluateAll(inputs => inputs.map(input => input.getAttribute('aria-label') || input.textContent.trim())), ['系统', '浅色', '深色'])
  const dark = themes.getByRole('radio', { name: '深色' })
  assert.equal(await dark.isChecked(), true)
  await dark.press('ArrowRight')
  const system = themes.getByRole('radio', { name: '系统', exact: true })
  assert.equal(await system.isChecked(), true)
  await system.press('ArrowLeft')
  assert.equal(await dark.isChecked(), true)
  await dark.press('Tab')
  assert.equal(await themes.evaluate(group => group.contains(document.activeElement)), false)
  await page.waitForSelector('html.dark[data-astryx-theme="neutral"][data-theme="dark"]')
  await page.goBack()
  await page.waitForURL('**/#/instances')
  await list.waitFor()
  await settingsLink.click()
  await page.waitForURL('**/#/settings')
  await page.getByRole('heading', { name: '设置', level: 1, exact: true }).waitFor()
  assert.equal(await page.locator('#page-actions').getByRole('button', { name: '新增' }).count(), 0)
  await page.goBack()
  await list.waitFor()
  assert.equal(await page.locator('#page-actions').getByRole('button', { name: '新增' }).count(), 1)
  await page.reload()
  await list.waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await page.evaluate(() => localStorage.getItem('multi-gpt.theme')), 'dark')
})

test('Ctrl+K 通过备注打开实例，Ctrl+B 折叠状态跨刷新保留', async ({ openWorkspace }) => {
  const id = '11111111-1111-4111-8111-111111111111'
  const page = await openWorkspace({ profiles: [{
    id, name: '测试', app: 'chatgpt', note: '工作账号', color: '#be185d', source: 'managed',
    root: 'C:/fixture/profile', proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01T00:00:00Z',
  }] })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: '搜索', exact: true })
  await palette.getByRole('combobox').fill('工作账号')
  await palette.getByRole('option', { name: '测试', exact: true }).waitFor()
  await palette.getByRole('combobox').press('Enter')
  await page.waitForURL('**/#/instances/' + id)
  await page.keyboard.press('Control+b')
  assert.ok((await page.context().cookies()).some(cookie => cookie.name === 'sidebar_state' && cookie.value === 'false'))
  await page.reload()
  await page.getByRole('heading', { name: '测试', exact: true }).first().waitFor()
  await page.keyboard.press('Control+b')
  assert.ok((await page.context().cookies()).some(cookie => cookie.name === 'sidebar_state' && cookie.value === 'true'))
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  assert.equal(await nav.getByRole('link', { name: 'MultiAWE' }).count(), 0)
  assert.equal(await nav.getByRole('button', { name: '折叠侧边栏' }).count(), 0)
  await page.getByRole('button', { name: '展开或折叠侧栏' }).click()
  assert.ok((await page.context().cookies()).some(cookie => cookie.name === 'sidebar_state' && cookie.value === 'false'))
  await page.getByRole('link', { name: '跳至内容' }).focus()
  await page.keyboard.press('Enter')
  assert.equal(new URL(page.url()).hash, '#/instances/' + id)
})

test('工作空间与设置共用侧栏宽度，返回实例时保留分组折叠状态', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  const handle = page.getByRole('separator', { name: '调整侧边栏尺寸' })
  const bounds = await handle.boundingBox()
  const defaultWidth = 256
  assert.equal((await nav.boundingBox()).width, defaultWidth)
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 65, y, { steps: 5 })
  await page.mouse.up()
  const resizedWidth = (await nav.boundingBox()).width
  assert.ok(resizedWidth > defaultWidth + 50)

  const profile = nav.getByRole('link', { name: '测试 A', exact: true })
  const detail = await profile.getAttribute('href')
  const group = nav.getByRole('button', { name: 'ChatGPT' })
  await profile.click()
  await page.waitForURL('**/' + detail)
  await group.click()
  await profile.waitFor({ state: 'hidden' })
  await nav.getByRole('link', { name: '设置', exact: true }).click()
  const categories = page.getByRole('navigation', { name: '设置分类' })
  await categories.waitFor()
  assert.equal((await categories.boundingBox()).width, resizedWidth)
  assert.equal(await nav.count(), 0)
  const general = categories.getByRole('button', { name: '常规', exact: true })
  const searchFrame = await categories.locator('.astryx-text-input').boundingBox()
  const categoryRow = await general.boundingBox()
  assert.equal(searchFrame.x, categoryRow.x)
  assert.equal(searchFrame.width, categoryRow.width)
  await general.click()
  await page.waitForURL('**/#/settings')
  await page.getByRole('heading', { level: 2, name: '常规', exact: true }).waitFor()
  assert.equal(await general.getAttribute('aria-current'), 'page')
  await categories.getByRole('button', { name: '返回工作区', exact: true }).click()
  await page.waitForURL('**/' + detail)
  await group.waitFor()
  assert.equal(await group.getAttribute('aria-expanded'), 'false')
  await group.click()
  await profile.waitFor()
  assert.equal(await profile.getAttribute('aria-current'), 'page')

  const overflow = nav.getByRole('button', { name: '测试 A操作', exact: true })
  await profile.hover()
  await overflow.click()
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Control+b')
  await profile.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+b')
  await profile.waitFor()
  assert.equal(await overflow.getAttribute('aria-expanded'), 'false')

  await nav.getByRole('button', { name: 'ChatGPT' }).click()
  await profile.waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+b')
  await group.press('Enter')
  const flyout = page.getByRole('dialog')
  const instance = flyout.getByRole('link', { name: '测试 A' })
  await instance.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '打开资料目录' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'openFolder'))
})

test('窄窗口抽屉可导航，实例右键菜单保留资料目录操作', async ({ openWorkspace }) => {
  const page = await openWorkspace({ viewport: { width: 720, height: 520 } })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.getByRole('button', { name: '展开或折叠侧栏' }).click()
  const drawer = page.getByRole('dialog')
  const profile = drawer.getByRole('link', { name: '测试 A', exact: true })
  await profile.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '打开资料目录' }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'openFolder'))
  await profile.click()
  await page.waitForURL('**/#/instances/11111111-1111-4111-8111-111111111111')
  await drawer.waitFor({ state: 'hidden' })
})

test('已显示的通知跟随系统主题，错误图标与正文颜色不同', async ({ openWorkspace }) => {
  const page = await openWorkspace({ theme: 'auto', mica: true })
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(() => window.emitDesktopEvent('runtime-error', { message: '读取采样失败' }))
  const toast = page.locator('.astryx-toast[data-type="error"]')
  await toast.waitFor()
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.locator('html.' + colorScheme).waitFor()
    const surface = await page.locator('.workspace-content').evaluate(el => getComputedStyle(el).backgroundColor)
    const colors = await toast.evaluate(el => ({
      background: getComputedStyle(el).backgroundColor,
      title: getComputedStyle(el.querySelector('strong')).color,
      icon: getComputedStyle(el.querySelector('svg')).stroke,
    }))
    assert.equal(colors.background, surface)
    assert.notEqual(colors.title, surface)
    assert.notEqual(colors.icon, colors.title)
  }
})

test('监控错误通知可重试，停止超时通知可强制结束', async ({ openWorkspace }) => {
  const id = '11111111-1111-4111-8111-111111111111'
  const page = await openWorkspace()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(() => window.emitDesktopEvent('runtime-error', { message: '读取采样失败' }))
  await page.getByText('监控暂不可用', { exact: true }).waitFor()
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await page.getByText('监控暂不可用', { exact: true }).waitFor({ state: 'hidden' })
  await page.evaluate(id => window.testRuntime({ profiles: [{ id, state: 'running', errorCode: 'STOP_TIMEOUT', error: 'Stop timed out' }] }), id)
  await page.getByText('测试 A 停止超时', { exact: true }).waitFor()
  await page.getByRole('button', { name: '强制结束', exact: true }).click()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'forceStop'))
})

test('桌面快捷方式区分详情和定位，导航后仍响应原生事件', async ({ openWorkspace }) => {
  const id = '11111111-1111-4111-8111-111111111111'
  const page = await openWorkspace({ destinations: [{ kind: 'open', id, action: null }],
    runtimes: [{ id, state: 'running', visible: true }] })
  await page.waitForURL('**/#/instances/' + id)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => ['start', 'focus'].includes(r.action))), false)
  await page.getByRole('link', { name: '实例', exact: true }).click()
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await page.evaluate(id => window.testLaunch({ kind: 'open', id, action: 'focus' }), id)
  await page.waitForURL('**/#/instances/' + id)
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'focus'))
})

test('工作区和设置共用两栏留白，收起侧栏或切换抽屉时保留边距', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  async function check(withNav = true) {
    const { width, height } = page.viewportSize()
    const content = await page.locator('.workspace-content').boundingBox()
    const title = await page.locator('.window-titlebar').boundingBox()
    assert.equal(content.y, title.y + title.height)
    assert.equal(width - content.x - content.width, 8)
    assert.equal(height - content.y - content.height, 8)
    if (withNav) {
      const nav = await page.locator('nav:visible').first().boundingBox()
      assert.equal(nav.x, 8)
      assert.equal(nav.y, content.y)
      assert.equal(nav.height, content.height)
      assert.equal(content.x - nav.x - nav.width, 8)
    } else assert.equal(content.x, 8)
  }
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await check()
  await page.getByRole('link', { name: '测试 A', exact: true }).click()
  await page.waitForURL('**/#/instances/*')
  await check()
  await page.keyboard.press('Control+i')
  await page.waitForURL('**/#/instances')
  await check()
  await page.keyboard.press('Control+b')
  await page.waitForFunction(() => document.querySelector('nav').clientWidth < 150)
  await check()
  await page.keyboard.press('Control+,')
  await page.locator('.settings-content').waitFor()
  await check()
  await page.setViewportSize({ width: 720, height: 520 })
  await page.getByRole('navigation').waitFor({ state: 'hidden' })
  await check(false)
  await page.keyboard.press('Control+i')
  await page.getByRole('region', { name: '实例列表' }).waitFor()
  await check(false)
})

test('实例列表和详情页的滚动条出现或消失时，卡片左右均留出 12px', async ({ openWorkspace }) => {
  const page = await openWorkspace({ viewport: { width: 1100, height: 1000 } })
  const main = page.locator('#main-content')
  for (const selector of ['[data-profile-id]', 'section[aria-labelledby="profile-config-heading"]']) {
    const card = main.locator(selector).first()
    await card.waitFor()
    const initial = await card.boundingBox()
    const panel = await page.locator('.workspace-content').boundingBox()
    assert.equal(initial.x - panel.x, 12)
    assert.equal(panel.x + panel.width - initial.x - initial.width, 12)
    for (const overflow of [false, true, false]) {
      const scrollable = await main.evaluate((el, short) => {
        el.style.maxHeight = short ? '200px' : ''
        return el.scrollHeight > el.clientHeight
      }, overflow)
      assert.equal(scrollable, overflow)
      const current = await card.boundingBox()
      assert.equal(current.x, initial.x)
      assert.equal(current.width, initial.width)
    }
    if (selector === '[data-profile-id]') await card.getByRole('link').first().click()
  }
})

test('分栏线位于栏间，随指针高亮，双击重置当前视图的默认宽度', async ({ openWorkspace }) => {
  const page = await openWorkspace()
  const handle = page.getByRole('separator', { name: '调整侧边栏尺寸' })
  for (const width of [256, 224]) {
    const nav = page.locator('nav:visible').first()
    const before = await nav.boundingBox()
    const gap = await handle.boundingBox()
    assert.equal(gap.x, before.x + before.width)
    assert.equal(gap.width, 8)
    assert.equal(gap.x + gap.width, (await page.locator('.workspace-content').boundingBox()).x)
    const x = gap.x + 4
    await page.mouse.move(x, gap.y + 110)
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.astryx-resize-handle'), '::after').opacity === '1')
    assert.equal(await handle.evaluate(el => getComputedStyle(el, '::after').width), '3px')
    await page.mouse.down()
    await page.mouse.move(x + 60, gap.y + 180, { steps: 4 })
    assert.equal(await handle.evaluate(el => el.style.getPropertyValue('--resize-position')), '180px')
    await page.mouse.up()
    assert.equal((await nav.boundingBox()).width, width + 60)
    await handle.dblclick()
    assert.equal((await nav.boundingBox()).width, width)
    if (width === 256) {
      await page.keyboard.press('Control+,')
      await page.locator('.settings-content').waitFor()
    }
  }
  await page.setViewportSize({ width: 720, height: 520 })
  await page.getByRole('navigation', { name: '设置分类' }).waitFor({ state: 'hidden' })
  await page.keyboard.press('Control+b')
  await page.getByRole('dialog').getByRole('group', { name: '设置分类' }).waitFor()
  assert.equal(await handle.count(), 0)
})

test('设置页滚动条在进入内容区时显示，拖动滑块保持两栏宽度', async ({ openWorkspace }) => {
  const page = await openWorkspace({ path: '/settings', viewport: { width: 948, height: 520 } })
  await page.getByRole('region', { name: '配置与日志', exact: true }).waitFor()
  const main = page.locator('#main-content')
  const bounds = await main.boundingBox()
  const initial = await main.evaluate(el => ({
    track: el.offsetWidth - el.clientWidth,
    thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').borderWidth,
    ink: getComputedStyle(el).getPropertyValue('--scroll-ink'),
  }))
  assert.equal(initial.track, 12)
  assert.equal(initial.thumb, '4px')
  const x = bounds.x + bounds.width - 6
  await page.mouse.move(x - 100, bounds.y + 60)
  await page.waitForFunction(ink => getComputedStyle(document.getElementById('main-content')).getPropertyValue('--scroll-ink') !== ink, initial.ink)
  await page.mouse.move(x, bounds.y + 60)
  await page.mouse.down()
  await page.mouse.move(x, bounds.y + 135, { steps: 6 })
  await page.mouse.up()
  await page.waitForFunction(() => document.getElementById('main-content').scrollTop > 0)
  assert.deepEqual(await main.boundingBox(), bounds)
  await page.mouse.move(60, 75)
  await page.waitForFunction(ink => getComputedStyle(document.getElementById('main-content')).getPropertyValue('--scroll-ink') === ink, initial.ink)
})

test('长实例列表的导航滚动条与调宽区域互不遮挡', async ({ openWorkspace }) => {
  const profiles = Array.from({ length: 16 }, (_, index) => ({
    id: '40000000-1111-4111-8111-' + (100000000000 + index),
    name: '实例 ' + index, app: 'chatgpt', note: '', color: '#be185d', source: 'managed',
    root: 'C:/fixture/' + index, proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01',
  }))
  const page = await openWorkspace({ profiles, viewport: { width: 948, height: 525 } })
  const list = page.locator('nav > div').filter({ has: page.locator('.instance-nav-row') })
  const bounds = await list.boundingBox()
  const handle = page.getByRole('separator', { name: '调整侧边栏尺寸' })
  const gap = await handle.boundingBox()
  assert.equal(gap.x, bounds.x + bounds.width)
  assert.equal(await list.evaluate(el => el.offsetWidth - el.clientWidth), 12)
  await page.mouse.move(gap.x - 6, bounds.y + 48)
  await page.mouse.down()
  await page.mouse.move(gap.x - 6, bounds.y + 119, { steps: 5 })
  await page.mouse.up()
  await page.waitForFunction(() => Array.from(document.querySelectorAll('nav > div')).some(el => el.scrollTop > 0))
  assert.deepEqual(await handle.boundingBox(), gap)
  assert.equal(await page.locator('#main-content').evaluate(el => el.scrollTop), 0)
})
