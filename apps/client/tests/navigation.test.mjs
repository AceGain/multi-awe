import { test, expect } from 'bun:test'
import { navigationActions, readNavigationShortcuts, defaultNavigationShortcuts } from '../src/lib/navigation-shortcuts.ts'

test('existing user shortcuts survive retirement of the assistant', () => {
  const saved = { ...defaultNavigationShortcuts, create: 'Alt+J', assistant: 'Alt+J' }
  const shortcuts = readNavigationShortcuts(JSON.stringify(saved))
  expect(Object.keys(shortcuts)).toEqual([...navigationActions])
  expect(shortcuts.create).toBe('Alt+J')
  expect(shortcuts).not.toHaveProperty('assistant')
})
test('legacy numeric shortcuts retain valid user customizations', () => {
  const old = { create: 'Control+I', instances: 'Control+2', search: 'Alt+K', assistant: 'Control+1' }
  expect(readNavigationShortcuts(JSON.stringify(old))).toEqual({
    create: 'Control+I', instances: 'Control+2', search: 'Alt+K', settings: 'Control+,',
  })
})
