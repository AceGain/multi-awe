import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { Snapshot } from '@multi-awe/shared'
export const useRuntimeStore = defineStore('runtime', () => {
  const snapshot = ref<Snapshot>()
  const monitorError = ref('')
  function accept(value: Snapshot) {
    snapshot.value = value
    monitorError.value = ''
  }
  function runtime(id: string) {
    return snapshot.value?.profiles.find((p) => p.id === id)
  }
  function metrics(id?: string) {
    const items = snapshot.value?.processes.filter((p) => p.profileId === id && p.role !== 'helper') ?? []
    return {
      count: items.length,
      cpu:
        items.length && items.every((p) => p.cpu != null)
          ? items.reduce((sum, p) => sum + (p.cpu ?? 0), 0)
          : null,
      memory:
        items.length && items.every((p) => p.memory != null)
          ? items.reduce((sum, p) => sum + (p.memory ?? 0), 0)
          : null,
    }
  }
  return { snapshot, monitorError, accept, runtime, metrics }
})
