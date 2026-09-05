import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'

test('neutral follows the existing theme setting through navigation and reload', async t => {
  const page = await openWorkspace(t, { desktop: false })
  const list = page.getByRole('region', { name: '实例列表' })
  await list.waitFor()
  assert.equal(await list.getByRole('button', { name: '新建实例' }).isDisabled(), true)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.getByRole('dialog')
  await settings.getByText('深色', { exact: true }).click()
  await page.waitForSelector('html.dark[data-astryx-theme="neutral"][data-theme="dark"]')
  await settings.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('link', { name: '助手', exact: true }).click()
  await page.getByRole('region', { name: 'MultiAWE 助手对话' }).waitFor()
  assert.equal(await page.locator('#page-actions').getByRole('button', { name: '新增' }).count(), 0)
  await page.goBack()
  await list.waitFor()
  assert.equal(await page.locator('#page-actions').getByRole('button', { name: '新增' }).count(), 1)
  await page.reload()
  await list.waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  assert.equal(await page.evaluate(() => localStorage.getItem('multi-gpt.theme')), 'dark')
})
