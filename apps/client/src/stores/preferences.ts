import { computed } from 'vue'
import { defineStore } from 'pinia'
import { useColorMode } from '@vueuse/core'
import { parsePreferences } from '@multi-awe/shared'

export const usePreferencesStore = defineStore('preferences', () => {
  // Keep the original preference key so renaming the product preserves the selected theme.
  const colorMode = useColorMode({ storageKey: 'multi-gpt.theme' })
  const theme = computed(() => colorMode.store.value)

  function setTheme(value: unknown) {
    const preferences = parsePreferences({ theme: value })
    colorMode.store.value = preferences.theme
  }

  return { theme, setTheme }
})
