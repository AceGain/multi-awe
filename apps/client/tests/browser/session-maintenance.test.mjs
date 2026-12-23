import assert from 'node:assert/strict'
import { test } from './workspace.mjs'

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
      enabledIds: [], intervalDays: 3,
      profiles: ids.map(id => ({ id, status: 'idle', lastAttemptAt: null, nextDueAt: null, message: '' })),
    }
    const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__)
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      const request = args?.request
      if (command !== 'engine_request' || !request?.action.endsWith('SessionMaintenance')) return invoke(command, args)
      window.testRequests.push(structuredClone(request))
      if (request.action === 'setSessionMaintenance') {
        state.enabledIds = request.enabledIds
        state.intervalDays = request.intervalDays
        for (const p of state.profiles) p.nextDueAt = state.enabledIds.includes(p.id) ? '2026-12-01T00:00:00Z' : null
      }
      if (request.action === 'runSessionMaintenance') {
        if (window.failNextMaintenance) {
          window.failNextMaintenance = false
          throw { message: '客户端暂不可用' }
        }
        Object.assign(state.profiles.find(p => p.id === request.id), {
          status: window.nextMaintenanceStatus, lastAttemptAt: '2026-11-30T00:00:00Z',
        })
      }
      return structuredClone(state)
    }
  }, [chat, antigravity])
  await page.getByRole('link', { name: '设置', exact: true }).click()
  const settings = page.getByRole('region', { name: '设置', exact: true })
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '登录维护', exact: true }).click()
  await page.waitForURL('**/#/settings/maintenance')
  const panel = settings.getByRole('region', { name: '登录维护', exact: true })
  const work = panel.getByRole('region', { name: 'Work' })
  const home = panel.getByRole('region', { name: 'Home' })
  await work.getByRole('checkbox').waitFor()
  return { page, panel, work, home }
}

test('maintenance groups instances by app and keeps optional details out of idle rows', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  for (const [app, name] of [['ChatGPT', 'Work'], ['Antigravity', 'Home']]) {
    const group = panel.getByRole('region', { name: app, exact: true })
    assert.equal(await group.getByRole('heading', { name: app }).count(), 1)
    assert.equal(await group.getByRole('region', { name, exact: true }).count(), 1)
  }
  assert.equal(await panel.getByRole('region', { name: 'Claude' }).count(), 0)
  assert.doesNotMatch(await home.innerText(), /上次尝试|下次计划|尚无记录|尚无计划/)
  await panel.getByText('首次执行时间与跳过规则').click()
  assert.match(await panel.innerText(), /已在运行的实例会跳过本轮/)
  await page.evaluate(() => {
    window.nextMaintenanceStatus = 'verified'
    window.maintenanceFixture.profiles[0].message = '已联网验证当前会话。'
  })
  await work.getByRole('button', { name: '立即执行' }).click()
  const result = work.getByText('官方已确认会话可用')
  await result.waitFor()
  assert.ok(await work.getByText('已联网验证当前会话。').isHidden())
  await result.click()
  await work.getByText('已联网验证当前会话。').waitFor()
  await page.setViewportSize({ width: 390, height: 760 })
  assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth))
})

test('maintenance defaults to off, validates its interval and keeps unsaved selections while polling', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  assert.equal(await panel.getByRole('region', { name: 'Other' }).count(), 0)
  assert.equal(await work.getByRole('checkbox').isChecked(), false)
  assert.equal(await home.getByRole('checkbox').isChecked(), false)
  const interval = panel.getByRole('spinbutton', { name: '执行间隔（天）' })
  const save = panel.getByRole('button', { name: '保存计划' })
  assert.equal(await interval.inputValue(), '3')
  await work.getByRole('checkbox').check()
  await interval.fill('31')
  assert.ok(await save.isDisabled())
  await interval.fill('7')
  await page.evaluate(() => { window.maintenanceFixture.profiles[0].status = 'requested' })
  await work.getByText('已请求刷新，续期未确认').waitFor({ timeout: 12000 })
  assert.ok(await work.getByRole('checkbox').isChecked())
  assert.equal(await interval.inputValue(), '7')
  await save.click()
  await work.locator('time[datetime="2026-12-01T00:00:00Z"]').waitFor()
  assert.ok(await save.isDisabled())
  assert.deepEqual(await page.evaluate(() => window.testRequests.filter(r => r.action === 'setSessionMaintenance')), [
    { action: 'setSessionMaintenance', enabledIds: [chat], intervalDays: 7 },
  ])
})

test('one-time maintenance shows provider outcomes without enabling a schedule and supports retry', async ({ openWorkspace }) => {
  const { page, panel, work, home } = await openMaintenance(openWorkspace)
  await page.evaluate(() => { window.failNextMaintenance = true })
  await work.getByRole('button', { name: '立即执行' }).click()
  await panel.getByRole('alert').filter({ hasText: '客户端暂不可用' }).waitFor()
  for (const [instance, status, label] of [
    [work, 'needsLogin', '需要重新登录'],
    [work, 'unsupported', '当前登录方式不支持维护'], [work, 'verified', '官方已确认会话可用'],
    [home, 'awakened', '已唤起客户端，续期未确认'], [home, 'active', '客户端已在运行，续期未确认'],
    [home, 'error', '执行失败'],
  ]) {
    await page.evaluate(value => { window.nextMaintenanceStatus = value }, status)
    await instance.getByRole('button', { name: '立即执行' }).click()
    await instance.getByText(label, { exact: true }).waitFor()
    await instance.locator('time[datetime="2026-11-30T00:00:00Z"]').waitFor()
    assert.equal(await instance.getByRole('checkbox').isChecked(), false)
  }
  assert.equal(await page.evaluate(() => window.testRequests.some(r => r.action === 'setSessionMaintenance')), false)
})
