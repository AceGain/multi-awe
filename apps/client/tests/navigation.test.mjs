import { test } from 'node:test'
import assert from 'node:assert/strict'
import { navigationActions, readNavigationShortcuts, defaultNavigationShortcuts } from '../src/lib/navigation-shortcuts.ts'

test('existing user shortcuts survive retirement of the assistant', () => {
  const saved = { ...defaultNavigationShortcuts, create: 'Alt+J', assistant: 'Alt+J' }
  const shortcuts = readNavigationShortcuts(JSON.stringify(saved))
  assert.deepEqual(Object.keys(shortcuts), navigationActions)
  assert.equal(shortcuts.create, 'Alt+J')
  assert.equal('assistant' in shortcuts, false)
})
test('legacy numeric shortcuts retain valid user customizations', () => {
  const old = { create: 'Control+I', instances: 'Control+2', search: 'Alt+K', assistant: 'Control+1' }
  assert.deepEqual(readNavigationShortcuts(JSON.stringify(old)), {
    create: 'Control+I', instances: 'Control+2', search: 'Alt+K', settings: 'Control+,',
  })
})
