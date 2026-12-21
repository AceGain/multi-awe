export const navigationActions = ['create', 'search', 'assistant', 'instances', 'settings'] as const
export type NavigationAction = typeof navigationActions[number]
export type NavigationShortcuts = Record<NavigationAction, string>

export const navigationLabels = {
  create: 'sidebar.addInstance', search: 'sidebar.search', assistant: 'assistant.title', instances: 'instances.title', settings: 'settings.title',
} as const

export const shortcutLabels = {
  search: 'shortcuts.palette', settings: 'shortcuts.settings', create: 'sidebar.addInstance',
  instances: 'shortcuts.instances', assistant: 'shortcuts.assistant',
} as const

const primary = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? 'Meta' : 'Control'
export const defaultNavigationShortcuts: NavigationShortcuts = {
  create: primary + '+N', search: primary + '+K', assistant: primary + '+A', instances: primary + '+I', settings: primary + '+,',
}

export function shortcutFromEvent(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return ''
  if (!(event.ctrlKey || event.metaKey || event.altKey)) return ''
  const typed = event.key.toUpperCase()
  const key = /^[A-Z0-9,]$/.test(typed) ? typed : event.code === 'Comma' ? ',' : event.code.replace(/^(Key|Digit)/, '')
  if (!/^[A-Z0-9,]$/.test(key)) return ''
  return [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', key].filter(Boolean).join('+')
}

export function shortcutLabel(combo: string) {
  return combo.replace('Control', 'Ctrl').replace('Meta', primary === 'Meta' ? '⌘' : 'Win')
}

export function isReservedShortcut(combo: string) {
  // Keep the sidebar toggle and standard text-editing commands available.
  return /^(Control|Meta)\+[BCVXYZ]$/.test(combo) || combo === 'Control+Shift+Z' || combo === 'Shift+Meta+Z'
}

export function readNavigationShortcuts(raw: string | null): NavigationShortcuts {
  if (!raw) return { ...defaultNavigationShortcuts }
  const values = JSON.parse(raw)
  // Older releases stored all four bindings, including unchanged defaults.
  if (values && typeof values === 'object' && !Object.hasOwn(values, 'settings')) {
    values.settings = defaultNavigationShortcuts.settings
    for (const [action, oldKey] of [['assistant', '1'], ['instances', '2']] as const) {
      const next = defaultNavigationShortcuts[action]
      if (values[action] === primary + '+' + oldKey && !Object.values(values).includes(next)) values[action] = next
    }
  }
  const combos = navigationActions.map(action => values?.[action])
  const valid = combos.every(combo => typeof combo === 'string' && /Control|Alt|Meta/.test(combo) &&
    /^(Control\+)?(Alt\+)?(Shift\+)?(Meta\+)?[A-Z0-9,]$/.test(combo) && !isReservedShortcut(combo))
  if (!valid || new Set(combos).size !== combos.length) return { ...defaultNavigationShortcuts }
  return { create: values.create, search: values.search, assistant: values.assistant, instances: values.instances, settings: values.settings }
}
