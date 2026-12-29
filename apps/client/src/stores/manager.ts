import {
  parseConfig,
  parseProfileInput,
  parseSettings,
  type Bootstrap,
  type Candidate,
  type Config,
  type Installation,
  type LogEntry,
  type ProfileDefaults,
  type ProfileInput,
  type ProfileRemoval,
  type Settings,
  type SourceInventory,
  type Request,
  type Snapshot,
} from '@multi-awe/shared'
import {
  desktop, native, NativeError, nativeError, nativeMessage, submitProfile, type NativeMessage, type ProfileSubmission,
} from '@/services/native'
import { getPreferencesStore } from '@/stores/preferences'
import { defaultNavigationShortcuts } from '@/lib/navigation-shortcuts'
import { proxy } from 'valtio/vanilla'
import { bindStore } from './store'
import { translate as t } from '@/i18n'

// Coordinates UI requests and cached results. Lifecycle workflows live in the Rust engine.
function createManagerStore() {
  const state = proxy({
    config: null as Config | null,
    profileDefaults: undefined as ProfileDefaults | undefined,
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

  function acceptInventory(data: SourceInventory) {
    state.installations = {
      chatgpt: data.installation,
      antigravity: data.antigravityInstallation ?? null,
      claude: data.claudeInstallation ?? null,
    }
    state.sources = data.sources ?? []
  }
  function acceptCandidates(candidates: Candidate[]) {
    state.candidates = candidates.map(candidate => ({ ...candidate, app: candidate.app ?? 'chatgpt' }))
  }
  function acceptBootstrap(data: Bootstrap) {
    state.config = parseConfig(data.config, getPreferencesStore().locale)
    state.profileDefaults = data.profileDefaults
    applyPreferences(state.config.settings)
    acceptInventory(data)
    acceptCandidates(data.candidates)
    state.dataDir = data.dataDir
    state.logs = data.logs
  }
  function applyPreferences({ theme, locale }: Settings) {
    const preferences = getPreferencesStore()
    preferences.setTheme(theme)
    preferences.setLocale(locale)
  }
  function acceptSettings(data: Config) {
    if (state.config && data.revision < state.config.revision) return
    state.config = parseConfig(data)
    // Settings writes only change the proxy part of the editor defaults.
    if (state.profileDefaults) {
      state.profileDefaults = { ...state.profileDefaults, proxy: state.config.settings.defaultProxy }
    }
    applyPreferences(state.config.settings)
  }
  function runtime(id: string) {
    return state.snapshot?.profiles.find(profile => profile.id === id)
  }
  function metrics(id: string) {
    return runtime(id)?.metrics ?? { count: 0, cpu: null, memory: null }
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
  function showSnapshot(next: Snapshot) {
    state.snapshot = next
    state.monitorError = ''
  }
  async function acceptSnapshot(next: Snapshot) {
    const current = state.config
    // A pre-save sample can arrive after the edited proxy badge. Only accept
    // a lower revision if the config was actually restored from backup.
    const older = current && next.configRevision < current.revision
    if (!older) showSnapshot(next)
    if (current && next.configRevision !== current.revision) {
      try {
        const data = await native<Bootstrap>({ action: 'bootstrap' })
        if (state.config && state.config !== current && data.config.revision < state.config.revision) return
        if (older && next.configRevision === data.config.revision) showSnapshot(next)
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
  async function saveProfile(request: ProfileSubmission, launchAfter: boolean, revision?: number) {
    return execute('saveProfile', async () => {
      const saving = request.action === 'saveProfile'
      const result = await submitProfile(saving
        ? { ...request, profile: parseProfileInput(request.profile, getPreferencesStore().locale) }
        : request, launchAfter, revision)
      if (!state.config || result.config.revision >= state.config.revision) {
        state.config = parseConfig(result.config)
        state.profileDefaults = result.profileDefaults
        if (result.candidates) acceptCandidates(result.candidates)
        if (result.proxyPending !== undefined && state.snapshot && state.snapshot.configRevision < result.config.revision) {
          const row = runtime(result.profile.id)
          if (row) row.proxyPending = result.proxyPending
        }
      }
      if (saving) {
        state.notice = t('profile.saved')
        await refreshLogs().catch(reason => {
          if (result.launch?.status !== 'failed') report(reason)
        })
      } else {
        // A committed import can close the password form immediately.
        void refreshLogs().catch(() => {})
      }
      if (result.launch?.status === 'submitted') state.notice = nativeMessage(result.launch.notice)
      if (saving && result.launch?.status === 'failed') report(nativeError(result.launch.error))
      return result
    }, 'caller')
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
      acceptSettings(
        await native<Config>({ action: 'saveSettings', settings: parseSettings(value, getPreferencesStore().locale) }, revision),
      )
      state.notice = t('settings.saved')
      return true
    }, errorTarget)
  }
  async function resetSettings() {
    return execute('settings', async () => {
      acceptSettings(await native<Config>({ action: 'resetSettings' }))
      getPreferencesStore().setShortcuts(defaultNavigationShortcuts)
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
    return execute(id, async () => {
      const removed = await native<ProfileRemoval>({ action: 'removeProfile', id }, state.config?.revision)
      if (!state.config || removed.revision >= state.config.revision) {
        state.config = parseConfig(removed)
        state.profileDefaults = removed.profileDefaults
        acceptCandidates(removed.candidates)
        if (removed.hiddenSource) acceptInventory(removed.hiddenSource)
      }
      if (removed.hiddenSource) await refresh()
      else state.notice = t('instances.removed')
      await refreshLogs().catch(report)
      return true
    })
  }
  function openFolder(target: 'profile' | 'logs' | 'data', id?: string) {
    return execute('folder', () => native({ action: 'openFolder', target, id: id ?? null }))
  }
  function canFocus(id: string) {
    return runtime(id)?.capabilities.canFocus ?? false
  }
  return Object.assign(state, {
    report, clearError, acceptSnapshot, refresh, load, execute, refreshLogs, saveProfile,
    changeSource, reorderProfiles, saveSettings, resetSettings, action, canFocus, remove, openFolder, runtime, metrics,
  })
}

export const { getStore: getManagerStore, useStore: useManagerStore } = bindStore(createManagerStore)
