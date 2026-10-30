import { proxy } from 'valtio/vanilla'
import { bindStore } from './store'

export type SettingsSection = 'appearance' | 'general' | 'shortcuts' | 'maintenance' | 'agent'

function createSettingsDialogStore() {
  const state = proxy({
    open: false,
    section: 'appearance' as SettingsSection,
    providerEditorRequested: false,
    show,
    showProvider,
  })

  function show(next: SettingsSection = 'appearance') {
    state.section = next
    state.providerEditorRequested = false
    state.open = true
  }

  function showProvider() {
    show('agent')
    state.providerEditorRequested = true
  }

  return state
}

export const { getStore: getSettingsDialogStore, useStore: useSettingsDialogStore } = bindStore(createSettingsDialogStore)
