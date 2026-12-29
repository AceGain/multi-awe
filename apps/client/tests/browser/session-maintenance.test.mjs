import assert from 'node:assert/strict'
import { test } from './workspace.mjs'
import { assertNoFrame } from './field-layout.mjs'

const chat = '11111111-1111-4111-8111-111111111111'
const antigravity = '22222222-2222-4222-8222-222222222222'
const claude = '33333333-3333-4333-8333-333333333333'

async function openMaintenance(openWorkspace) {
  const profiles = [[chat, 'chatgpt', 'Work'], [antigravity, 'antigravity', 'Home'], [claude, 'claude', 'Other']]
    .map(([id, app, name]) => ({
      id, app, name, color: '#be185d', note: '', source: 'managed', root: 'C:/fixture/' + id,
      proxy: { mode: 'system', url: '' }, createdAt: '2026-01-01T00:00:00Z',
    }))
  const page = await openWorkspace({ profiles })
  await page.evaluate(ids => {
    const state = window.maintenanceFixture = {
      planRevision: 0, enabled: false, autoBackup: true, enabledIds: [], intervalDays: 3,
      profiles: ids.map(id => ({ id, status: 'idle', lastTrigger: null, lastAttemptAt: null, nextDueAt: null, message: '', backupTimes: [] })),
    }
    const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__)
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const request = args?.request
      if (command === 'engine_request' && request?.action === 'restoreMaintenanceBackup') {
        window.testRequests.push(structuredClone(request))
        if (window.rejectRestore) throw { message: '迁移包中的账号与原实例不同。' }
        return { messageKey: 'migration.loginUpdated' }
      }
      if (command !== 'engine_request' || !(request?.action.endsWith('SessionMaintenance') ||
        ['setMaintenanceEnabled', 'setMaintenanceAutoBackup'].includes(request?.action))) return invoke(command, args)
      window.testRequests.push(structuredClone(request))
      if (request.action === 'setMaintenanceAutoBackup') {
        if (!state.enabled || window.failBackupChange) throw { message: '备份设置保存失败' }
        state.planRevision++
        state.autoBackup = request.enabled
      }
      if (request.action === 'setMaintenanceEnabled' || request.action === 'setSessionMaintenance') {
        if (request.action === 'setMaintenanceEnabled') state.enabled = request.enabled
        else {
          if (!state.enabled) throw { message: '请先启用登录维护' }
          if (request.planRevision !== state.planRevision) throw { message: '维护计划已更改，请刷新并核对后重新保存。' }
          state.enabledIds = request.enabledIds
          state.intervalDays = request.intervalDays
        }
        state.planRevision++
        for (const p of state.profiles) p.nextDueAt = state.enabled && state.enabledIds.includes(p.id) ? '2026-12-01T00:00:00Z' : null
      }
      if (request.action === 'disableSessionMaintenance') {
        if (window.failNextDisable) {
          window.failNextDisable = false
          throw { message: '写入失败' }
        }
        state.planRevision++
        state.enabledIds = state.enabledIds.filter(id => id !== request.id)
        state.profiles.find(p => p.id === request.id).nextDueAt = null
      }
      if (request.action === 'runSessionMaintenance') {
        if (window.failNextMaintenance) {
          window.failNextMaintenance = false
          throw { message: '客户端暂不可用' }
        }
        Object.assign(state.profiles.find(p => p.id === request.id), {
          status: window.nextMaintenanceStatus, lastTrigger: 'manual', message: window.nextMaintenanceReason ?? '', lastAttemptAt: '2026-11-30T00:00:00Z',
        })
      }
      return structuredClone(state)
    }
  }, [chat, antigravity, claude])
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '设置', exact: true })
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '登录维护', exact: true }).click()
  await page.waitForURL('**/#/settings/maintenance')
  const panel = settings.getByRole('region', { name: '登录维护', exact: true })
  const work = panel.getByRole('region', { name: 'Work' })
  const home = panel.getByRole('region', { name: 'Home' })
  await work.getByRole('checkbox').waitFor()
  const master = panel.getByRole('switch', { name: '启用登录维护' })
  const backup = panel.getByRole('switch', { name: '自动备份' })
  return { page, panel, work, home, master, backup }
}

test('登录维护的设置和实例分组无外框，名称和提示与标题左对齐', async ({ openWorkspace }) => {
  const { page, panel, master, work } = await openMaintenance(openWorkspace)
  await master.check()
  const options = panel.locator('[data-setting="maintenance"]')
  const help = options.getByText(/勾选实例或修改间隔后请保存计划/)
  await help.waitFor()
  for (const width of [1100, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await page.getByRole('navigation', { name: '设置分类' }).waitFor({ state: width === 390 ? 'hidden' : 'visible' })
    await assertNoFrame(options)
    await assertNoFrame(work)
    const left = (await panel.getByRole('heading', { name: '登录维护', exact: true }).boundingBox()).x
    assert.equal((await work.getByRole('heading', { name: 'Work' }).boundingBox()).x, left)
    for (const label of ['启用登录维护', '自动备份', '维护间隔']) {
      const text = options.getByText(label, { exact: true }).first()
      assert.equal((await text.boundingBox()).x, left, label)
    }
    assert.equal((await help.boundingBox()).x, left)
  }
})

test('master switch gates scheduling, retains choices and saves backup changes independently', async ({ openWorkspace }) => {
  const { page, panel, work, home, master, backup } = await openMaintenance(openWorkspace)
  const interval = panel.getByRole('spinbutton')
  const save = panel.getByRole('button', { name: '保存计划' })
  assert.equal(await master.isChecked(), false)
  assert.ok(await backup.isDisabled())
  assert.ok(await interval.isDisabled())
  assert.ok(await work.getByRole('checkbox').isDisabled())
  assert.ok(await work.getByRole('button', { name: '立即执行' }).isEnabled())
  await master.check()
  assert.ok(await backup.isEnabled())
  assert.ok(await backup.isChecked())
  await work.getByRole('checkbox').check()
  await interval.fill('7')
  await page.evaluate(() => { window.failBackupChange = true })
  await backup.click()
  await panel.getByRole('alert').filter({ hasText: '备份设置保存失败' }).waitFor()
  assert.ok(await backup.isChecked())
  await page.evaluate(() => { window.failBackupChange = false })
  await backup.uncheck()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
  assert.equal(await page.evaluate(() => window.maintenanceFixture.intervalDays), 3)
  await save.click()
  await work.locator('time').waitFor()
  await master.uncheck()
  assert.ok(await backup.isDisabled())
  assert.ok(await interval.isDisabled())
  assert.ok(await save.isDisabled())
  assert.ok(await work.getByRole('checkbox').isDisabled())
  assert.ok(await work.getByRole('checkbox').isChecked())
  assert.ok(await home.getByRole('checkbox').isDisabled())
  assert.equal(await work.locator('time').count(), 0)
  await work.getByText(/计划已暂停/).waitFor()
  await master.check()
  assert.equal(await backup.isChecked(), false)
  assert.equal(await interval.inputValue(), '7')
  assert.ok(await work.getByRole('checkbox').isChecked())
  await work.locator('time').waitFor()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [chat])
})

test('maintenance guide opens offline and keeps unsaved settings on return', async ({ openWorkspace }) => {
  const { page, panel, work, master } = await openMaintenance(openWorkspace)
  await master.check()
  await work.getByRole('checkbox').check()
  await panel.getByRole('spinbutton').fill('9')
  await panel.getByRole('link', { name: '维护说明' }).click()
  await page.waitForURL('**/#/settings/maintenance?guide=maintenance')
  const article = panel.getByRole('article', { name: '维护说明' })
  await article.getByRole('heading', { name: '登录维护的功能设计与使用场景' }).waitFor()
  assert.deepEqual(await article.getByRole('heading', { level: 2 }).allTextContents(), ['功能设计', '使用场景'])
  assert.match(await article.innerText(), /无人使用时，5 分钟后关闭本轮启动的实例/)
  assert.match(await article.innerText(), /首次计划时间是周四/)
  assert.equal(await master.isVisible(), false)
  const jump = panel.getByRole('combobox', { name: '跳转到章节' })
  await jump.selectOption({ label: '维护期间使用或关闭实例' })
  const heading = article.getByRole('heading', { name: '维护期间使用或关闭实例' })
  const { y } = await heading.boundingBox()
  assert.ok(y >= (await jump.boundingBox()).y && y < 240)
  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth))
  await panel.getByRole('link', { name: '返回登录维护' }).click()
  await page.waitForURL('**/#/settings/maintenance')
  assert.equal(await panel.getByRole('spinbutton').inputValue(), '9')
  assert.ok(await work.getByRole('checkbox').isChecked())
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'runSessionMaintenance')), false)
})

test('maintenance groups instances by app and keeps optional details out of idle rows', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  for (const [app, name] of [['ChatGPT', 'Work'], ['Antigravity', 'Home'], ['Claude', 'Other']]) {
    const group = panel.getByRole('region', { name: app, exact: true })
    assert.equal(await group.getByRole('heading', { name: app }).count(), 1)
    assert.equal(await group.getByRole('region', { name, exact: true }).count(), 1)
  }
  assert.doesNotMatch(await panel.innerText(), /静置 5 分钟后停止实例及其后台进程|首次执行时间与跳过规则/)
  assert.doesNotMatch(await home.innerText(), /上次尝试|下次计划|尚无记录|尚无计划/)
  await page.evaluate(() => { window.nextMaintenanceStatus = 'running' })
  await work.getByRole('button', { name: '立即执行' }).click()
  await work.getByText('正在维护', { exact: true }).waitFor()
  await work.getByText('手动执行', { exact: true }).waitFor()
  await work.getByText(/启动后静置 5 分钟/).waitFor()
  await work.getByRole('button', { name: '接管实例' }).click()
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'takeOverSessionMaintenance')), [
    { action: 'takeOverSessionMaintenance', id: chat, attempt: '2026-11-30T00:00:00Z' },
  ])
  await page.evaluate(() => Object.assign(window.maintenanceFixture.profiles[0], { status: 'takenOver', message: '检测到用户操作，本轮不再自动关闭。' }))
  await work.getByText('用户接管', { exact: true }).waitFor({ timeout: 12000 })
  await work.getByText('检测到用户操作，本轮不再自动关闭。').waitFor()
  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth))
})

test('maintenance defaults to off, validates its interval and keeps unsaved selections while polling', async ({ openWorkspace }) => {
  const { page, panel, work, home, master } = await openMaintenance(openWorkspace)
  await master.check()
  const other = panel.getByRole('region', { name: 'Other' })
  await other.getByRole('checkbox').check()
  assert.equal(await work.getByRole('checkbox').isChecked(), false)
  assert.equal(await home.getByRole('checkbox').isChecked(), false)
  const interval = panel.getByRole('spinbutton', { name: '执行间隔（天）' })
  const save = panel.getByRole('button', { name: '保存计划' })
  assert.equal(await interval.inputValue(), '3')
  await work.getByRole('checkbox').check()
  await interval.fill('31')
  assert.ok(await save.isDisabled())
  await interval.fill('7')
  await page.evaluate(() => Object.assign(window.maintenanceFixture.profiles[0], {
    status: 'completed', message: '实例已在运行，本轮已跳过。',
  }))
  await work.getByText('实例已在运行，本轮已跳过。').waitFor({ timeout: 12000 })
  await work.getByText('来源未记录', { exact: true }).waitFor()
  assert.ok(await work.getByRole('checkbox').isChecked())
  assert.equal(await interval.inputValue(), '7')
  await save.click()
  await work.locator('time[datetime="2026-12-01T00:00:00Z"]').waitFor()
  assert.ok(await save.isDisabled())
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'setSessionMaintenance')), [
    { action: 'setSessionMaintenance', planRevision: 1, enabledIds: [chat, claude], intervalDays: 7 },
  ])
})

test('disabling one schedule immediately preserves other drafts and the active run', async ({ openWorkspace }) => {
  const { page, panel, work, home, master } = await openMaintenance(openWorkspace)
  await master.check()
  const other = panel.getByRole('region', { name: 'Other' })
  const interval = panel.getByRole('spinbutton')
  const save = panel.getByRole('button', { name: '保存计划' })
  await work.getByRole('checkbox').check()
  await home.getByRole('checkbox').check()
  await page.evaluate(() => Object.assign(window.maintenanceFixture.profiles[0], {
    status: 'running', lastTrigger: 'automatic', lastAttemptAt: '2026-11-30T00:00:00Z',
  }))
  await save.click()
  await work.getByText('自动计划', { exact: true }).waitFor()
  await other.getByRole('checkbox').check()
  await interval.fill('31')
  await work.getByRole('checkbox').uncheck()
  await work.locator('time[datetime="2026-12-01T00:00:00Z"]').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'disableSessionMaintenance')), [
    { action: 'disableSessionMaintenance', id: chat },
  ])
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [antigravity])
  assert.equal(await page.evaluate(() => window.maintenanceFixture.intervalDays), 3)
  assert.equal(await interval.inputValue(), '31')
  assert.ok(await other.getByRole('checkbox').isChecked())
  await work.getByText('正在维护', { exact: true }).waitFor()
  await work.getByText('自动计划', { exact: true }).waitFor()
  await interval.fill('7')
  await save.click()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [antigravity, claude])
})

test('failed disable keeps the saved selection visible and supports retry', async ({ openWorkspace }) => {
  const { page, panel, work, master } = await openMaintenance(openWorkspace)
  await master.check()
  await work.getByRole('checkbox').check()
  await panel.getByRole('button', { name: '保存计划' }).click()
  await page.evaluate(() => { window.failNextDisable = true })
  await work.getByRole('checkbox').click()
  await panel.getByRole('alert').filter({ hasText: /关闭自动维护失败.*写入失败/ }).waitFor()
  assert.ok(await work.getByRole('checkbox').isChecked())
  await work.getByRole('checkbox').uncheck()
  await work.getByText('自动维护未开启。').waitFor()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
})

test('local recovery requires confirmation and only submits the chosen instance and time', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  const dates = ['2026-11-30T00:00:00+00:00', '2026-11-27T00:00:00+00:00']
  await page.evaluate(times => {
    Object.assign(window.maintenanceFixture.profiles[0], { status: 'completed', lastTrigger: 'automatic', backupTimes: times })
    Object.assign(window.maintenanceFixture.profiles[1], { status: 'running', lastTrigger: 'automatic', backupTimes: times })
  }, dates)
  await work.getByText(/^凭证备份/).click()
  await home.getByText(/^凭证备份/).click()
  assert.ok(await home.getByRole('button', { name: '恢复凭证' }).first().isDisabled())
  const restore = work.getByRole('button', { name: '恢复凭证' }).last()
  const requests = () => page.evaluate(() => window.testRequests.filter(r => r.action === 'restoreMaintenanceBackup'))
  await restore.click()
  await page.getByText('恢复“Work”的登录凭证？').waitFor()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual(await requests(), [])
  await page.evaluate(() => { window.rejectRestore = true })
  const confirm = async () => {
    await restore.click()
    await page.getByRole('button', { name: '恢复凭证', exact: true }).last().click()
  }
  await confirm()
  await panel.getByRole('alert').filter({ hasText: '账号与原实例不同' }).waitFor()
  assert.deepEqual(await requests(), [{ action: 'restoreMaintenanceBackup', id: chat, time: dates[1] }])
  await page.evaluate(() => { window.rejectRestore = false })
  await confirm()
  await work.getByText('登录状态已更新').waitFor()
  assert.equal(await work.getByRole('checkbox').isChecked(), false)
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'runSessionMaintenance')), false)
})

test('one-time maintenance shows provider outcomes without enabling a schedule and supports retry', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  await work.getByText('尚未执行', { exact: true }).waitFor()
  await work.getByText('自动维护未开启。').waitFor()
  await page.evaluate(() => { window.failNextMaintenance = true })
  await work.getByRole('button', { name: '立即执行' }).click()
  await panel.getByRole('alert').filter({ hasText: '客户端暂不可用' }).waitFor()
  for (const [instance, status, label, message] of [
    [work, 'completed', '维护结束', '静置 5 分钟，实例进程已退出。'],
    [panel.getByRole('region', { name: 'Other' }), 'completed', '维护结束', '用户提前停止了实例。'],
    [home, 'interrupted', '维护中断', '客户端异常退出，退出码 0xC0000005'],
    [home, 'takenOver', '用户接管', '检测到用户操作，本轮不再自动关闭。'],
    [home, 'error', '执行失败', '未检测到对应的官方桌面应用。'],
  ]) {
    await page.evaluate(([value, reason]) => { window.nextMaintenanceStatus = value; window.nextMaintenanceReason = reason }, [status, message])
    await instance.getByRole('button', { name: '立即执行' }).click()
    await instance.getByText(label, { exact: true }).waitFor()
    await instance.getByText('手动执行', { exact: true }).waitFor()
    await instance.getByText(message, { exact: true }).waitFor()
    await instance.locator('time[datetime="2026-11-30T00:00:00Z"]').waitFor()
    assert.equal(await instance.getByRole('checkbox').isChecked(), false)
  }
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'setSessionMaintenance')), false)
})

test('stale saves cannot restore removed instances and pausing discards unsaved choices', async ({ openWorkspace }) => {
  const { page, panel, work, master } = await openMaintenance(openWorkspace)
  const checkbox = work.getByRole('checkbox')
  const save = panel.getByRole('button', { name: '保存计划' })
  await master.check()
  await checkbox.check()
  await work.getByText('尚未保存，自动维护未生效。').waitFor()
  await master.uncheck()
  await master.check()
  assert.ok(!await checkbox.isChecked())
  await checkbox.check()
  await save.click()
  await work.locator('time').waitFor()
  await panel.getByRole('spinbutton').fill('7')
  await page.evaluate(() => {
    window.maintenanceFixture.planRevision++
    window.maintenanceFixture.enabledIds = []
    window.maintenanceFixture.profiles[0].nextDueAt = null
  })
  await save.click()
  await panel.getByRole('alert').filter({ hasText: '维护计划已更改' }).waitFor()
  assert.ok(!await checkbox.isChecked())
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
  assert.ok(await save.isDisabled())
  assert.equal(await panel.getByRole('spinbutton').inputValue(), '7')
  await panel.getByRole('button', { name: '已核对计划' }).click()
  await save.click()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
  assert.equal(await page.evaluate(() => window.maintenanceFixture.intervalDays), 7)
})

test('takeover identifies the exact running attempt and backup read problems are visible', async ({ openWorkspace }) => {
  const { page, work, master } = await openMaintenance(openWorkspace)
  const attempt = '2026-11-30T00:00:00Z'
  await page.evaluate(lastAttemptAt => Object.assign(window.maintenanceFixture.profiles[0], {
    status: 'running', lastAttemptAt, lastTrigger: 'automatic', backupUnavailable: true,
  }), attempt)
  await master.check()
  await work.getByRole('alert').filter({ hasText: '无法读取凭证备份列表' }).waitFor()
  await work.getByRole('button', { name: '接管实例' }).click()
  assert.deepEqual(await page.evaluate(() => window.testRequests.at(-1)), {
    action: 'takeOverSessionMaintenance', id: chat, attempt,
  })
})

test('scheduler errors have their own notification and excess backups are disclosed', async ({ openWorkspace }) => {
  const { page, master, work } = await openMaintenance(openWorkspace)
  await page.evaluate(() => {
    window.maintenanceFixture.profiles[0].backupCleanupPending = true
    window.maintenanceFixture.profiles[0].backupExtras = true
    window.emitDesktopEvent('runtime-error', { code: 'MAINTENANCE_SCHEDULER', message: '计划目录不可用' })
  })
  await page.getByText('登录维护调度失败，将自动重试。', { exact: true }).first().waitFor()
  await master.check()
  await work.getByRole('alert').filter({ hasText: '旧备份尚未清理完毕' }).waitFor()
  await work.getByText('旧备份目录中的其他文件已保留，不影响后续备份。').waitFor()
})

test('a slow save cannot block takeover, removing an instance or pausing all schedules', async ({ openWorkspace }) => {
  const { page, master, panel, work } = await openMaintenance(openWorkspace)
  await page.evaluate(() => {
    const state = window.maintenanceFixture
    state.enabledIds = [state.profiles[0].id]
    Object.assign(state.profiles[0], { status: 'running', lastAttemptAt: '2026-11-30T00:00:00Z', lastTrigger: 'automatic' })
    const api = window.__TAURI_INTERNALS__
    const invoke = api.invoke.bind(api)
    api.invoke = async (command, args) => {
      const result = await invoke(command, args)
      if (args?.request?.action === 'setSessionMaintenance') await new Promise(resolve => { window.releaseSave = resolve })
      return result
    }
  })
  await master.check()
  const save = panel.getByRole('button', { name: '保存计划' })
  await panel.getByRole('spinbutton').fill('5')
  await save.click()
  await page.waitForFunction(() => !!window.releaseSave)
  await work.getByRole('button', { name: '接管实例' }).click()
  await work.getByRole('checkbox').uncheck()
  await master.uncheck()
  await page.evaluate(() => window.releaseSave())
  await save.waitFor()
  assert.ok(!await master.isChecked())
  assert.ok(!await work.getByRole('checkbox').isChecked())
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => [
    'takeOverSessionMaintenance', 'disableSessionMaintenance', 'setMaintenanceEnabled',
  ].includes(r.action)).slice(-3).map(r => r.action)), [
    'takeOverSessionMaintenance', 'disableSessionMaintenance', 'setMaintenanceEnabled',
  ])
})

test('external edits preserve pending choices and require review before saving', async ({ openWorkspace }) => {
  const { page, master, panel, work } = await openMaintenance(openWorkspace)
  await master.check()
  await work.getByRole('checkbox').check()
  await panel.getByRole('spinbutton').fill('7')
  await page.evaluate(() => {
    window.maintenanceFixture.planRevision++
    window.maintenanceFixture.autoBackup = false
  })
  await panel.getByRole('alert').filter({ hasText: '计划在别处有更新' }).waitFor({ timeout: 12000 })
  assert.ok(await work.getByRole('checkbox').isChecked())
  assert.equal(await panel.getByRole('spinbutton').inputValue(), '7')
  const save = panel.getByRole('button', { name: '保存计划' })
  assert.ok(await save.isDisabled())
  await panel.getByRole('button', { name: '已核对计划' }).click()
  await save.click()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [chat])
  assert.equal(await page.evaluate(() => window.maintenanceFixture.autoBackup), false)
})

test('removing a pending opt-in invalidates a delayed save before it is committed', async ({ openWorkspace }) => {
  const { page, master, panel, work } = await openMaintenance(openWorkspace)
  await master.check()
  await work.getByRole('checkbox').check()
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__
    const invoke = api.invoke.bind(api)
    api.invoke = async (command, args) => {
      if (args?.request?.action === 'setSessionMaintenance') await new Promise(resolve => { window.sendSave = resolve })
      return invoke(command, args)
    }
  })
  await panel.getByRole('button', { name: '保存计划' }).click()
  await page.waitForFunction(() => !!window.sendSave)
  await work.getByRole('checkbox').uncheck()
  await page.waitForFunction(() => window.testRequests.some(r => r.action === 'disableSessionMaintenance'))
  await page.evaluate(() => window.sendSave())
  await panel.getByRole('alert').filter({ hasText: '维护计划已更改' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.maintenanceFixture.enabledIds), [])
  assert.ok(!await work.getByRole('checkbox').isChecked())
})
