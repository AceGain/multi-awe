import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { parseConfig, type Bootstrap, type Config, type Installation, type LogEntry } from '@multi-awe/shared'
export const useProfilesStore = defineStore('profiles', () => {
  const config = ref<Config | null>(null)
  const installation = ref<Installation | null>(null)
  const opencodeInstallation = ref<Installation | null>(null)
  const candidates = ref<Bootstrap['candidates']>([])
  const dataDir = ref('')
  const logs = ref<LogEntry[]>([])
  const profiles = computed(() => config.value?.profiles ?? [])
  function accept(data: Bootstrap) {
    config.value = parseConfig(data.config)
    installation.value = data.installation
    opencodeInstallation.value = data.opencodeInstallation
    candidates.value = data.candidates
    dataDir.value = data.dataDir
    logs.value = data.logs
  }
  return { config, installation, opencodeInstallation, candidates, dataDir, logs, profiles, accept }
})
