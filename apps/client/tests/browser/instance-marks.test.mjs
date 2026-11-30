import assert from 'node:assert/strict'
import test from 'node:test'
import { openWorkspace } from './workspace.mjs'

const brands = [
  { app: 'chatgpt', title: 'OpenAI', color: '#19c37d', brandFills: ['currentColor'] },
  { app: 'antigravity', title: 'Antigravity', color: '#17826a', brandFills: ['#ffe432', '#fc413d', '#00b95c', '#3186ff'] },
  { app: 'claude', title: 'Claude', color: '#7a4bbb', brandFills: ['#d97757'] },
]
const profiles = brands.flatMap(({ app, title, color }) => ['managed', 'imported', 'default'].map(source => ({
  id: crypto.randomUUID(), name: title + ' ' + source, app, source,
  color: app === 'chatgpt' && source === 'imported' ? '#be185d' : color,
  root: source === 'default' ? '' : 'C:/fixture/' + app, note: '', createdAt: '2026-01-01T00:00:00Z',
  proxy: { mode: 'system', url: '' },
})))

test('list and sidebar use the original brand marks for source profiles and each independent profile’s chosen color in both themes', async t => {
  const page = await openWorkspace(t, { profiles, theme: 'auto' })
  const list = page.getByRole('list', { name: '实例', exact: true })
  const nav = page.getByRole('navigation', { name: '工作空间导航' })
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme })
    await page.locator('html.' + theme).waitFor()
    for (const profile of profiles) {
      const { title, brandFills } = brands.find(brand => brand.app === profile.app)
      const listLink = list.locator(`[data-profile-id="${profile.id}"]`).getByRole('link')
      const sidebarLink = nav.getByRole('link', { name: profile.name, exact: true })
      for (const [location, link] of [['list', listLink], ['sidebar', sidebarLink]]) {
        const svg = link.locator('svg').filter({ has: page.locator('title', { hasText: title }) })
        await svg.waitFor()
        const key = [profile.name, location, theme].join(' ')
        const mark = await svg.evaluate((icon, expected) => {
          const sample = document.createElement('span')
          return {
            fills: [...new Set([...icon.querySelectorAll('path[d]')].map(shape => getComputedStyle(shape).fill))],
            expected: expected.map(color => {
              if (color === 'currentColor') return getComputedStyle(icon).color
              sample.style.color = color
              return sample.style.color
            }),
            graphicElements: [...icon.children].map(element => element.localName).filter(name => name !== 'title'),
            glyphWidth: icon.querySelector('path')?.getBoundingClientRect().width,
            iconWidth: icon.getBoundingClientRect().width,
          }
        }, profile.source === 'default' ? brandFills : [profile.color])
        if (profile.app === 'chatgpt') {
          assert.deepEqual(mark.graphicElements, ['path'], key)
          assert.equal(mark.glyphWidth, mark.iconWidth, key)
        }
        if (mark.expected.length === 1) assert.deepEqual(mark.fills, mark.expected, key)
        else for (const color of mark.expected) assert.ok(mark.fills.includes(color), key + ' missing ' + color)
      }
    }
  }
})

test('Antigravity color marks resolve their own masks and filters in each location', async t => {
  const page = await openWorkspace(t, { profiles })
  const source = profiles.find(profile => profile.app === 'antigravity' && profile.source === 'default')
  const title = page.locator('title', { hasText: 'Antigravity' })
  const listMark = page.locator(`[data-profile-id="${source.id}"]`).locator('svg').filter({ has: title })
  const sidebarMark = page.getByRole('navigation').getByRole('link', { name: source.name, exact: true })
    .locator('svg').filter({ has: title })
  for (const mark of [listMark, sidebarMark]) {
    const localReferences = await mark.evaluate(svg => {
      const references = svg.querySelectorAll('[mask], [filter]')
      return references.length > 0 && [...references].every(element => {
        const url = element.getAttribute('mask') ?? element.getAttribute('filter')
        const id = /^url\(#(.+)\)$/.exec(url)?.[1]
        return id && svg.contains(document.getElementById(id))
      })
    })
    assert.ok(localReferences)
  }
  const before = await sidebarMark.screenshot({ animations: 'disabled' })
  await listMark.evaluate(svg => { svg.style.display = 'none' })
  assert.deepEqual(await sidebarMark.screenshot({ animations: 'disabled' }), before)
})
