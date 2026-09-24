import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'

const brands = [
  { app: 'chatgpt', title: 'OpenAI', color: '#be185d' },
  { app: 'antigravity', title: 'Antigravity', color: '#17826a' },
  { app: 'claude', title: 'Claude', color: '#7a4bbb' },
]
const profiles = brands.flatMap(({ app, title, color }) => ['managed', 'default'].map(source => ({
  id: crypto.randomUUID(), name: title + ' ' + source, app, source, color,
  root: source === 'default' ? '' : 'C:/fixture/' + app, note: '', createdAt: '2026-01-01T00:00:00Z',
  proxy: { mode: 'system', url: '' },
})))

test('list and sidebar render each brand SVG with its instance or theme color', async t => {
  const page = await openWorkspace(t, { profiles, theme: 'auto' })
  const list = page.getByRole('list', { name: '实例', exact: true })
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  const lightColors = new Map()
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await page.locator('html.' + theme).waitFor()
    for (const profile of profiles) {
      const title = brands.find(brand => brand.app === profile.app).title
      const listLink = list.locator(`[data-profile-id="${profile.id}"]`).getByRole('link')
      const sidebarLink = nav.getByRole('link', { name: profile.name, exact: true })
      for (const [location, link] of [['list', listLink], ['sidebar', sidebarLink]]) {
        const svg = link.locator('svg').filter({ has: page.locator('title', { hasText: title }) })
        await svg.waitFor()
        const key = profile.name + ' ' + location
        const mark = await svg.evaluate((icon, color) => {
          const sample = document.createElement('span')
          sample.style.color = color
          return {
            title: icon.querySelector('title').textContent,
            fills: [...icon.querySelectorAll('path[d]')].map(path => getComputedStyle(path).fill),
            instanceColor: sample.style.color,
            inheritedColor: getComputedStyle(icon.parentElement).color,
          }
        }, profile.color)
        assert.equal(mark.title, title, key)
        const paint = profile.source === 'default' ? mark.inheritedColor : mark.instanceColor
        assert.deepEqual([...new Set(mark.fills)], [paint], key + ' ' + theme)
        if (profile.source === 'default') {
          if (theme === 'light') lightColors.set(key, paint)
          else assert.notEqual(paint, lightColors.get(key), key + ' should follow theme changes')
        }
      }
    }
  }
})
