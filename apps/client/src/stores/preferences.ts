import { parsePreferences, type Theme } from '@multi-awe/shared'
import { proxy } from 'valtio/vanilla'
import { bindStore } from './store'

const storageKey = 'multi-gpt.theme'

function storedTheme(): Theme {
  try {
    return parsePreferences({ theme: localStorage.getItem(storageKey) ?? undefined }).theme
  } catch {
    return 'auto'
  }
}

function createPreferencesStore() {
  const state = proxy({ theme: storedTheme(), setTheme })
  const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined

  function applyTheme() {
    if (typeof document === 'undefined') return
    const dark = state.theme === 'dark' || (state.theme === 'auto' && !!media?.matches)
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('light', !dark)
  }

  function setTheme(value: unknown) {
    state.theme = parsePreferences({ theme: value }).theme
    applyTheme()
    try {
      localStorage.setItem(storageKey, state.theme)
    } catch {
      // A storage restriction still permits applying the theme in this window.
    }
  }

  media?.addEventListener('change', applyTheme)
  if (typeof window !== 'undefined') {
    window.addEventListener?.('storage', event => {
      if (event.key === storageKey || event.key === null) {
        state.theme = storedTheme()
        applyTheme()
      }
    })
  }
  applyTheme()
  return state
}

export const { getStore: getPreferencesStore, useStore: usePreferencesStore } = bindStore(createPreferencesStore)
