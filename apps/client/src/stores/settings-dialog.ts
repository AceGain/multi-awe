import { defineStore } from 'pinia'
import { ref } from 'vue'

export type SettingsSection = 'appearance' | 'general' | 'agent'

export const useSettingsDialogStore = defineStore('settings-dialog', () => {
  const open = ref(false)
  const section = ref<SettingsSection>('appearance')

  function show(next: SettingsSection = 'appearance') {
    section.value = next
    open.value = true
  }

  return { open, section, show }
})
