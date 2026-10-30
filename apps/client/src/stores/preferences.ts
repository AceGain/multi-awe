import { defaultLocale, parsePreferences, type Locale, type Theme } from '@multi-awe/shared'
import { proxy } from 'valtio/vanilla'
import { bindStore } from './store.ts'
import { defaultNavigationShortcuts, readNavigationShortcuts, type NavigationShortcuts } from '../lib/navigation-shortcuts.ts'

const themeStorageKey = 'multi-gpt.theme'
const localeStorageKey = 'multi-gpt.locale'
const shortcutStorageKey = 'multi-awe.navigation-shortcuts'

function storedShortcuts() {
  try { return readNavigationShortcuts(globalThis.window?.localStorage?.getItem(shortcutStorageKey) ?? null) }
  catch { return { ...defaultNavigationShortcuts } }
}

function storedTheme(): Theme {
  try {
    return parsePreferences({ theme: globalThis.window?.localStorage?.getItem(themeStorageKey) ?? undefined }).theme
  } catch {
    return 'auto'
  }
}

function storedLocale(): Locale {
  try {
    return parsePreferences({ locale: globalThis.window?.localStorage?.getItem(localeStorageKey) ?? undefined }).locale
  } catch {
    return defaultLocale
  }
}

function createPreferencesStore() {
  const state = proxy({ theme: storedTheme(), locale: storedLocale(), shortcuts: storedShortcuts(), setTheme, setLocale, setShortcuts })
  const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined

  function applyTheme() {
    if (typeof document === 'undefined') return
    const dark = state.theme === 'dark' || (state.theme === 'auto' && !!media?.matches)
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('light', !dark)
  }

  function setShortcuts(value: NavigationShortcuts) {
    state.shortcuts = { ...value }
    try { globalThis.window?.localStorage?.setItem(shortcutStorageKey, JSON.stringify(value)) }
    catch { /* The shortcuts still apply in this window. */ }
  }

  function setTheme(value: unknown) {
    state.theme = parsePreferences({ theme: value }).theme
    applyTheme()
    try {
      globalThis.window?.localStorage?.setItem(themeStorageKey, state.theme)
    } catch {
      // A storage restriction still permits applying the theme in this window.
    }
  }

  function applyLocale() {
    if (typeof document !== 'undefined') document.documentElement.lang = state.locale
  }

  function setLocale(locale: Locale) {
    state.locale = locale
    applyLocale()
    try {
      globalThis.window?.localStorage?.setItem(localeStorageKey, locale)
    } catch {
      // The selected language remains active in this window.
    }
  }

  media?.addEventListener('change', applyTheme)
  if (typeof window !== 'undefined') {
    window.addEventListener?.('storage', event => {
      if (event.key === shortcutStorageKey || event.key === null) state.shortcuts = storedShortcuts()
      if (event.key === themeStorageKey || event.key === null) {
        state.theme = storedTheme()
        applyTheme()
      }
      if (event.key === localeStorageKey || event.key === null) {
        state.locale = storedLocale()
        applyLocale()
      }
    })
  }
  applyTheme()
  applyLocale()
  return state
}

export const { getStore: getPreferencesStore, useStore: usePreferencesStore } = bindStore(createPreferencesStore)
