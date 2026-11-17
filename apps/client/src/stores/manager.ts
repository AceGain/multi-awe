import { computed, ref, shallowRef } from 'vue'
import { defineStore, storeToRefs } from 'pinia'
import {
  parseConfig,
  parseProfileInput,
  parseSettings,
  type Bootstrap,
  type Config,
  type LogEntry,
  type ProfileInput,
  type Settings,
  type Snapshot,
} from '@multi-awe/shared'
import { desktop, native, NativeError } from '@/services/native'
import { usePreferencesStore } from '@/stores/preferences'
import { useProfilesStore } from '@/stores/profiles'
import { useRuntimeStore } from '@/stores/runtime'

// Coordinates UI requests and cached results. Lifecycle workflows live in the Rust engine.
export const useManagerStore = defineStore('manager', () => {
  const profilesStore = useProfilesStore()
  const runtimeStore = useRuntimeStore()
  const {
    config,
    profiles: savedProfiles,
    installation,
    opencodeInstallation,
    candidates,
    dataDir,
    logs,
  } = storeToRefs(profilesStore)
  const pendingOrder = shallowRef<string[]>()
  const profiles = computed(() => {
    const saved = savedProfiles.value
    const ids = pendingOrder.value
    if (!ids || ids.length !== saved.length) return saved

    const byId = new Map(saved.map((profile) => [profile.id, profile]))
    const ordered = ids.map((id) => byId.get(id)).filter((profile) => profile !== undefined)
    return ordered.length === saved.length ? ordered : saved
  })
  const { snapshot, monitorError } = storeToRefs(runtimeStore)
  const loading = ref(true),
    error = ref(''),
    errorCode = ref(''),
    backupAvailable = ref(false),
    notice = ref('')
  const busy = ref<Record<string, boolean>>({})
  function report(reason: unknown) {
    error.value = reason instanceof Error ? reason.message : String(reason)
    errorCode.value = reason instanceof NativeError ? reason.code : ''
    backupAvailable.value = reason instanceof NativeError && reason.backupAvailable
  }
  function clearError() {
    error.value = ''
    errorCode.value = ''
    backupAvailable.value = false
  }
  async function acceptSnapshot(next: Snapshot) {
    runtimeStore.accept(next)
    const current = config.value
    if (current && next.configRevision !== current.revision) {
      try {
        const data = await native<Bootstrap>({ action: 'bootstrap' })
        if (config.value && config.value !== current && data.config.revision < config.value.revision) return
        profilesStore.accept(data)
        usePreferencesStore().setTheme(config.value!.settings.theme)
      } catch (reason) {
        report(reason)
      }
    }
  }
  async function refresh() {
    if (!desktop || !config.value) return
    try {
      await acceptSnapshot(await native<Snapshot>({ action: 'snapshot' }))
    } catch (reason) {
      monitorError.value = reason instanceof Error ? reason.message : String(reason)
    }
  }
  async function load(action: 'bootstrap' | 'restore' = 'bootstrap') {
    if (!desktop) {
      loading.value = false
      return
    }
    loading.value = true
    try {
      profilesStore.accept(await native<Bootstrap>({ action }))
      usePreferencesStore().setTheme(config.value!.settings.theme)
      clearError()
      await refresh()
    } catch (reason) {
      report(reason)
    } finally {
      loading.value = false
    }
  }
  async function execute<T>(key: string, task: () => Promise<T>): Promise<T | undefined> {
    if (busy.value[key]) return undefined
    busy.value[key] = true
    clearError()
    notice.value = ''
    try {
      return await task()
    } catch (reason) {
      report(reason)
      return undefined
    } finally {
      busy.value[key] = false
    }
  }
  async function refreshLogs() {
    logs.value = await native<LogEntry[]>({ action: 'logs' })
  }
  async function saveProfile(value: ProfileInput, id?: string) {
    return execute('saveProfile', async () => {
      const result = await native<{ config: Config; profile: Config['profiles'][number] }>({
        action: 'saveProfile',
        profile: parseProfileInput(value),
        id: id ?? null,
      })
      config.value = parseConfig(result.config)
      notice.value = '实例配置已保存。'
      await refreshLogs()
      return result.profile
    })
  }
  async function reorderProfiles(ids: string[]) {
    return execute('reorderProfiles', async () => {
      pendingOrder.value = ids
      try {
        const saved = parseConfig(await native<Config>({ action: 'reorderProfiles', ids }))
        if (!config.value || saved.revision >= config.value.revision) config.value = saved
      } finally {
        pendingOrder.value = undefined
      }
    })
  }
  async function saveSettings(value: Settings) {
    return execute('settings', async () => {
      config.value = parseConfig(
        await native<Config>({ action: 'saveSettings', settings: parseSettings(value) }),
      )
      usePreferencesStore().setTheme(config.value.settings.theme)
      notice.value = '设置已保存。'
      return true
    })
  }
  async function action(
    id: string,
    kind: 'start' | 'focus' | 'stop' | 'forceStop' | 'restart' | 'applyAppearance',
  ) {
    return execute(id, async () => {
      const result = await native<{ message: string }>({ action: kind, id })
      notice.value = result.message
      await refreshLogs()
      return true
    })
  }
  async function remove(id: string) {
    return execute(id, async () => {
      config.value = parseConfig(await native<Config>({ action: 'removeProfile', id }))
      notice.value = '已移除管理记录，原资料完整保留。'
      await refreshLogs()
      return true
    })
  }
  function openFolder(target: 'profile' | 'logs' | 'data', id?: string) {
    return execute('folder', () => native({ action: 'openFolder', target, id: id ?? null }))
  }
  function canFocus(id: string) {
    const state = runtimeStore.runtime(id)?.state
    return (
      state === 'running' ||
      (state === 'unknown' &&
        profiles.value.some((profile) => profile.id === id && profile.app === 'opencode') &&
        snapshot.value?.processes.some(
          (process) => process.profileId === id && process.name.toLowerCase() === 'opencode-cli.exe',
        ) === true)
    )
  }
  return {
    config,
    profiles,
    installation,
    opencodeInstallation,
    candidates,
    dataDir,
    logs,
    snapshot,
    monitorError,
    loading,
    error,
    errorCode,
    backupAvailable,
    notice,
    busy,
    report,
    clearError,
    acceptSnapshot,
    refresh,
    load,
    execute,
    refreshLogs,
    saveProfile,
    reorderProfiles,
    saveSettings,
    action,
    canFocus,
    remove,
    openFolder,
    runtime: runtimeStore.runtime,
    metrics: runtimeStore.metrics,
  }
})
