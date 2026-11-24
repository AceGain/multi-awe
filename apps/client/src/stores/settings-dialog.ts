import { defineStore } from 'pinia'
import { ref } from 'vue'

export type SettingsSection = 'appearance' | 'general' | 'agent'

export const useSettingsDialogStore = defineStore('settings-dialog', () => {
  const open = ref(false)
  const section = ref<SettingsSection>('appearance')
  const providerEditorRequested = ref(false)

  function show(next: SettingsSection = 'appearance') {
    section.value = next
    providerEditorRequested.value = false
    open.value = true
  }

  function showProvider() {
    show('agent')
    providerEditorRequested.value = true
  }

  return { open, section, providerEditorRequested, show, showProvider }
})
