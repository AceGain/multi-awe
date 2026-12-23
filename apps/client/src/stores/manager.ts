import {
  parseConfig,
  parseProfileInput,
  parseSettings,
  type Bootstrap,
  type Config,
  type Installation,
  type LogEntry,
  type ProfileInput,
  type Settings,
  type Request,
  type Snapshot,
} from '@multi-awe/shared'
import { desktop, native, NativeError, nativeMessage, type NativeMessage } from '@/services/native'
import { getPreferencesStore } from '@/stores/preferences'
import { defaultNavigationShortcuts } from '@/lib/navigation-shortcuts'
import { proxy } from 'valtio/vanilla'
import { bindStore } from './store'
import { translate as t } from '@/i18n'

// Coordinates UI requests and cached results. Lifecycle workflows live in the Rust engine.
function createManagerStore() {
  const state = proxy({
    config: null as Config | null,
    settingsResetCount: 0,
    installations: { chatgpt: null, antigravity: null, claude: null } as Record<ProfileInput['app'], Installation | null>,
    sources: [] as Bootstrap['sources'],
    candidates: [] as Bootstrap['candidates'],
    dataDir: '',
    logs: [] as LogEntry[],
    pendingOrder: undefined as string[] | undefined,
    snapshot: undefined as Snapshot | undefined,
    monitorError: '',
    loading: true,
    error: '',
    errorCode: '',
    backupAvailable: false,
    notice: '',
    busy: {} as Record<string, boolean>,
    get profiles(): Config['profiles'] {
      const saved = this.config?.profiles ?? []
      const ids = this.pendingOrder
      if (!ids || ids.length !== saved.length) return saved
      const byId = new Map(saved.map(profile => [profile.id, profile]))
      const ordered = ids.map(id => byId.get(id)).filter(profile => profile !== undefined)
      return ordered.length === saved.length ? ordered : saved
    },
  })

  function acceptBootstrap(data: Bootstrap) {
    state.config = parseConfig(data.config, getPreferencesStore().locale)
    applyPreferences(state.config.settings)
    state.installations = {
      chatgpt: data.installation,
      antigravity: data.antigravityInstallation ?? null,
      claude: data.claudeInstallation ?? null,
    }
    state.sources = data.sources ?? []
    state.candidates = data.candidates.map(candidate => ({ ...candidate, app: candidate.app ?? 'chatgpt' }))
    state.dataDir = data.dataDir
    state.logs = data.logs
  }
  function applyPreferences({ theme, locale }: Settings) {
    const preferences = getPreferencesStore()
    preferences.setTheme(theme)
    preferences.setLocale(locale)
  }
  function runtime(id: string) {
    return state.snapshot?.profiles.find(profile => profile.id === id)
  }
  function metrics(id?: string) {
    const items = state.snapshot?.processes.filter(p => p.profileId === id && p.role !== 'helper') ?? []
    return {
      count: items.length,
      cpu: items.length && items.every(p => p.cpu != null) ? items.reduce((sum, p) => sum + (p.cpu ?? 0), 0) : null,
      memory: items.length && items.every(p => p.memory != null) ? items.reduce((sum, p) => sum + (p.memory ?? 0), 0) : null,
    }
  }
  function report(reason: unknown) {
    state.error = reason instanceof Error ? reason.message : String(reason)
    state.errorCode = reason instanceof NativeError ? reason.code : ''
    state.backupAvailable = reason instanceof NativeError && reason.backupAvailable
  }
  function clearError() {
    state.error = ''
    state.errorCode = ''
    state.backupAvailable = false
  }
  async function acceptSnapshot(next: Snapshot) {
    state.snapshot = next
    state.monitorError = ''
    const current = state.config
    if (current && next.configRevision !== current.revision) {
      try {
        const data = await native<Bootstrap>({ action: 'bootstrap' })
        if (state.config && state.config !== current && data.config.revision < state.config.revision) return
        acceptBootstrap(data)
      } catch (reason) {
        report(reason)
      }
    }
  }
  async function refresh() {
    if (!desktop || !state.config) return
    try {
      await acceptSnapshot(await native<Snapshot>({ action: 'snapshot' }))
    } catch (reason) {
      state.monitorError = reason instanceof Error ? reason.message : String(reason)
    }
  }
  async function load(action: 'bootstrap' | 'restore' = 'bootstrap') {
    if (!desktop) {
      state.loading = false
      return
    }
    state.loading = true
    try {
      const data = await native<Bootstrap>({ action: action === 'restore' ? 'restore' : 'discoverSources' })
      if (action !== 'restore' && state.config && state.config.revision > data.config.revision) return
      acceptBootstrap(data)
      clearError()
      await refresh()
    } catch (reason) {
      report(reason)
    } finally {
      state.loading = false
    }
  }
  async function execute<T>(key: string, task: () => Promise<T>, errorTarget: 'manager' | 'caller' = 'manager'): Promise<T | undefined> {
    if (state.busy[key]) return undefined
    state.busy[key] = true
    clearError()
    state.notice = ''
    try {
      return await task()
    } catch (reason) {
      if (errorTarget === 'caller') {
        if (reason instanceof NativeError && reason.code === 'CONFIG_CORRUPT') report(reason)
        throw reason
      }
      report(reason)
      return undefined
    } finally {
      state.busy[key] = false
    }
  }
  async function changeSource(request: Extract<Request, { action: 'reviewSources' | 'setInstallationRoot' | 'setSourceVisible' }>) {
    return execute('sources', async () => {
      const data = await native<Bootstrap>(request)
      if (!state.config || state.config.revision <= data.config.revision) acceptBootstrap(data)
      await refresh()
      return true
    })
  }
  async function refreshLogs() {
    state.logs = await native<LogEntry[]>({ action: 'logs' })
  }
  async function saveProfile(value: ProfileInput, id?: string, errorTarget: 'manager' | 'caller' = 'manager', revision = state.config?.revision) {
    return execute('saveProfile', async () => {
      const result = await native<{ config: Config; profile: Config['profiles'][number] }>({
        action: 'saveProfile',
        profile: parseProfileInput(value, getPreferencesStore().locale),
        id: id ?? null,
      }, revision)
      state.config = parseConfig(result.config)
      state.notice = t('profile.saved')
      await refreshLogs().catch(report)
      return result.profile
    }, errorTarget)
  }
  async function reorderProfiles(ids: string[]) {
    return execute('reorderProfiles', async () => {
      state.pendingOrder = ids
      try {
        const saved = parseConfig(await native<Config>({ action: 'reorderProfiles', ids }, state.config?.revision))
        if (!state.config || saved.revision >= state.config.revision) state.config = saved
      } finally {
        state.pendingOrder = undefined
      }
    })
  }
  async function saveSettings(value: Settings, errorTarget: 'manager' | 'caller' = 'manager', revision = state.config?.revision) {
    return execute('settings', async () => {
      state.config = parseConfig(
        await native<Config>({ action: 'saveSettings', settings: parseSettings(value, getPreferencesStore().locale) }, revision),
      )
      applyPreferences(state.config.settings)
      state.notice = t('settings.saved')
      return true
    }, errorTarget)
  }
  async function resetSettings() {
    return execute('settings', async () => {
      state.config = parseConfig(await native<Config>({ action: 'resetSettings' }))
      applyPreferences(state.config.settings)
      getPreferencesStore().setShortcuts(defaultNavigationShortcuts)
      state.settingsResetCount++
      state.notice = t('settings.restored')
      return true
    })
  }
  async function action(
    id: string,
    kind: 'start' | 'focus' | 'stop' | 'forceStop' | 'restart' | 'applyAppearance',
  ) {
    return execute(id, async () => {
      const result = await native<NativeMessage>({ action: kind, id })
      state.notice = nativeMessage(result)
      await refreshLogs()
      return true
    })
  }
  async function remove(id: string) {
    const profile = state.profiles.find(item => item.id === id)
    if (profile?.source === 'default') return changeSource({ action: 'setSourceVisible', app: profile.app, visible: false })
    return execute(id, async () => {
      state.config = parseConfig(await native<Config>({ action: 'removeProfile', id }))
      state.notice = t('instances.removed')
      await refreshLogs()
      return true
    })
  }
  function openFolder(target: 'profile' | 'logs' | 'data', id?: string) {
    return execute('folder', () => native({ action: 'openFolder', target, id: id ?? null }))
  }
  function canFocus(id: string) {
    return runtime(id)?.state === 'running'
  }
  return Object.assign(state, {
    report, clearError, acceptSnapshot, refresh, load, execute, refreshLogs, saveProfile,
    changeSource, reorderProfiles, saveSettings, resetSettings, action, canFocus, remove, openFolder, runtime, metrics,
  })
}

export const { getStore: getManagerStore, useStore: useManagerStore } = bindStore(createManagerStore)
