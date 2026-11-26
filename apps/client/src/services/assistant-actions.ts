import { invoke } from '@tauri-apps/api/core'
import {
  appLabels, formatBytes, formatRate, formatUptime, parseConfig, parseProfileInput, parseSettings, ProfileAppSchema, ProxySchema,
  type Config, type LogEntry, type Profile, type ProxyConfig, type Request, type Snapshot,
} from '@multi-awe/shared'
import {
  parseAssistantToolInput, type AssistantAction, type AssistantApproval, type AssistantToolInput,
  type DesktopApprovalResponse, type DesktopOperation,
} from '@multi-awe/shared/assistant'
import * as v from 'valibot'
import { desktop, native, NativeError, nativeMessage, type NativeMessage } from '@/services/native'
import { getManagerStore } from '@/stores/manager'
import { getPreferencesStore } from '@/stores/preferences'
import { suggestProfileName } from '@/lib/profile-name'
import { translate as t, type MessageKey } from '@/i18n'

export type AssistantValue = string | boolean | string[]
type Values = Record<string, AssistantValue>
type Option = { value: string; label: string }

export type AssistantField = {
  name: string
  label: string
  kind: 'text' | 'password' | 'textarea' | 'checkbox' | 'options' | 'directory' | 'openFile' | 'saveFile' | 'order' | 'color'
  required?: boolean
  options?: Option[]
  visibleWhen?: Record<string, string[]>
}

export type AssistantToolOutput = {
  status: 'ok' | 'pending' | 'error' | 'cancelled'
  message: string
  data?: unknown
  approval?: AssistantApproval
}
export type DesktopAuthorizer = (operation: DesktopOperation, confirmed: boolean) => Promise<DesktopApprovalResponse>

type Result = { kind: 'result'; output: AssistantToolOutput; details?: string }
type Form = {
  kind: 'form'
  title: string
  description?: string
  submitLabel: string
  fields: AssistantField[]
  values: Values
  action: AssistantAction
  targetId?: string
  ready?: boolean
  details?: string
  data?: {
    input?: AssistantToolInput
    replace?: boolean
    configRevision?: number
  }
}

export type AssistantPlan = Form | Result
type ExecuteDesktopAction = (parameters: DesktopOperation['parameters'], execute: () => Promise<AssistantPlan>) => Promise<AssistantPlan>

type CodexChat = { id: string; title: string; project: string }

const lifecycle = {
  startInstance: { command: 'start', label: 'instances.start' },
  focusInstance: { command: 'focus', label: 'instances.focus' },
  stopInstance: { command: 'stop', label: 'instances.stop' },
  restartInstance: { command: 'restart', label: 'instances.restart' },
  forceStopInstance: { command: 'forceStop', label: 'instances.forceStop' },
  applyAppearance: { command: 'applyAppearance', label: 'instances.reapplyAppearance' },
} as const
const directQueries = new Set<AssistantAction>(['listInstances', 'inspectInstance', 'readLogs', 'refresh', 'getSettings', 'listCodexChats'])

const appOptions = Object.entries(appLabels).map(([value, label]) => ({ value, label }))
const proxyOptions = { system: 'proxy.system', manual: 'proxy.manual', direct: 'proxy.direct' } as const
const sourceOptions = {
  managed: 'assistantTool.newIndependent', default: 'instances.defaultInstance',
  imported: 'instances.attach', migration: 'migration.import',
} as const
const exportScopes = { login: 'migration.signInOnly', instance: 'assistantTool.exportFull', data: 'migration.dataOnly' } as const
const importScopes = { package: 'assistantTool.packageScope', login: 'migration.signInOnly' } as const
const folders = { profile: 'assistantTool.instanceFolder', data: 'assistantTool.configFolder', logs: 'assistantTool.logFolder' } as const
const themes = { auto: 'appearance.system', light: 'appearance.light', dark: 'appearance.dark' } as const
const closeBehaviors = { tray: 'settings.hideToTray', exit: 'settings.quit' } as const

function result(message: string, data?: unknown, details?: string, status: AssistantToolOutput['status'] = 'ok'): Result {
  return { kind: 'result', output: { status, message, data }, details }
}

function form(action: AssistantAction, title: string, formOptions: Partial<Omit<Form, 'kind' | 'action' | 'title'>> = {}): Form {
  return { kind: 'form', action, title, submitLabel: t('assistantTool.continue'), fields: [], values: {}, ...formOptions }
}

function options(name: string, label: string, choices: Option[], visibleWhen?: AssistantField['visibleWhen']): AssistantField {
  return { name, label, kind: 'options', options: choices, required: true, visibleWhen }
}

export function isAssistantFieldVisible(field: AssistantField, values: Values): boolean {
  return !field.visibleWhen || Object.entries(field.visibleWhen).every(([name, choices]) => choices.includes(String(values[name] ?? '')))
}

function translatedOptions(choices: Record<string, MessageKey>): Option[] {
  return Object.entries(choices).map(([value, key]) => ({ value, label: t(key) }))
}

function instances(profiles: Profile[]): Option[] {
  return profiles.map(({ id, name, source }) => ({
    value: id,
    label: source === 'default' ? t('assistantTool.defaultName', { name }) : name,
  }))
}

function matchingProfiles(profiles: Profile[], target?: string) {
  const query = target?.trim().toLocaleLowerCase()
  if (!query) return []
  const exactId = profiles.find(profile => profile.id.toLowerCase() === query)
  return exactId ? [exactId] : profiles.filter(profile => {
    const name = profile.name.toLocaleLowerCase()
    return name === query || name === profile.app + ' ' + query
  })
}

function targetFor(input: AssistantToolInput, profiles: Profile[]): Profile | Form {
  const matches = matchingProfiles(profiles, input.target)
  if (matches.length === 1) return matches[0]!
  if (profiles.length === 0) throw new Error(t('assistantTool.noInstances'))
  return form(input.action, t('assistantTool.chooseInstance'), {
    description: input.target?.trim() ? t('assistantTool.chooseTargetHelp') : undefined,
    fields: [options('selectedId', t('assistant.targetInstance'), instances(matches.length ? matches : profiles))],
    data: { input },
  })
}

function proxyFields(): AssistantField[] {
  return [
    options('proxyMode', t('assistantTool.proxyMode'), translatedOptions(proxyOptions)),
    { name: 'proxyAddress', label: t('proxy.address'), kind: 'text', required: true,
      visibleWhen: { proxyMode: ['manual'] } },
  ]
}

function proxyValues(proxy: ProxyConfig, input?: AssistantToolInput['values']): Values {
  const mode = input?.proxyMode ?? (input?.proxyAddress ? 'manual' : proxy.mode)
  return { proxyMode: mode, proxyAddress: input?.proxyAddress ?? proxy.url }
}

function proxyFrom(values: Values): ProxyConfig {
  return v.parse(ProxySchema, {
    mode: values.proxyMode, url: values.proxyMode === 'manual' ? String(values.proxyAddress ?? '').trim() : '',
  }, { lang: getPreferencesStore().locale })
}

function text(values: Values, name: string, label: string): string {
  const value = values[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error(t('assistantTool.enterField', { label }))
  return value.trim()
}

function migrationPassword(values: Values, confirm = false): string {
  const password = typeof values.password === 'string' ? values.password : ''
  if ([...password].length < 6 || [...password].length > 1024) {
    throw new Error(t('migration.passwordLength'))
  }
  if (confirm && password !== values.confirmPassword) throw new Error(t('migration.passwordMismatch'))
  return password
}

function profileForm(input: AssistantToolInput, config: Config, profile?: Profile): Form {
  const prefill = input.values
  const source = profile?.source ?? (input.action === 'importInstance' ? 'migration' : prefill?.source ?? 'managed')
  const app = profile?.app ?? prefill?.app ?? 'chatgpt'
  const showRoot = { source: ['managed', 'migration', 'imported'] }
  const showMigration = { source: ['migration'] }
  const candidates = getManagerStore().candidates
    .filter(({ root }) => !config.profiles.some(p => p.root.toLowerCase() === root.toLowerCase()))
    .map(({ app, name, root }) => ({ value: root, label: appLabels[app] + ' · ' + name }))
  const fields: AssistantField[] = [
    ...(!profile ? [options('app', t('instances.appType'), appOptions)] : []),
    ...(!profile && input.action !== 'importInstance' ? [options('source', t('profile.source'), translatedOptions(sourceOptions))] : []),
    { name: 'name', label: t('profile.name'), kind: 'text', required: true },
    { name: 'note', label: t('profile.accountNote'), kind: 'textarea' },
    { name: 'color', label: t('profile.iconColor'), kind: 'color', visibleWhen: showRoot },
    ...(!profile ? [
      ...(candidates.length ? [{
        ...options('candidateRoot', t('assistantTool.detectedData'), [{ value: '', label: t('assistantTool.customFolder') }, ...candidates], {
          source: ['imported'],
        }), required: false,
      }] : []),
      { name: 'root', label: t('profile.root'), kind: 'directory', visibleWhen: showRoot } as const,
      options('scope', t('assistantTool.importScope'), translatedOptions(importScopes), showMigration),
      { name: 'path', label: t('assistantTool.package'), kind: 'openFile', required: true, visibleWhen: showMigration } as const,
      { name: 'password', label: t('migration.password'), kind: 'password', required: true, visibleWhen: showMigration } as const,
      { name: 'launchAfter', label: t('assistantTool.startAfter'), kind: 'checkbox' } as const,
    ] : []),
    ...proxyFields(),
  ]
  return form(input.action, profile ? t('assistantTool.editName', { name: profile.name }) : input.action === 'importInstance' ? t('migration.import') : t('assistantTool.addInstance'), {
    description: !profile ? t('assistantTool.rootHelp') : undefined,
    targetId: profile?.id,
    ready: profile
      ? Object.keys(prefill ?? {}).some(name =>
          ['name', 'note', 'proxyMode', 'proxyAddress'].includes(name) || (name === 'color' && source !== 'default'))
      : !!prefill?.name?.trim() && (source !== 'imported' || !!prefill.root?.trim()),
    data: { configRevision: config.revision, input },
    values: {
      source,
      app,
      name: prefill?.name ?? profile?.name ?? suggestProfileName(app, source === 'migration' ? 'managed' : source, config.profiles),
      note: prefill?.note ?? profile?.note ?? '',
      color: prefill?.color ?? profile?.color ?? '#be185d',
      root: prefill?.root ?? '',
      candidateRoot: '',
      scope: prefill?.scope === 'login' ? 'login' : 'package',
      path: prefill?.path ?? '',
      launchAfter: prefill?.launchAfter ?? true,
      ...proxyValues(profile?.proxy ?? config.settings.defaultProxy, prefill),
    },
    fields,
    submitLabel: profile ? t('assistantTool.save') : t('assistantTool.confirmAdd'),
  })
}

function settingsForm(input: AssistantToolInput, config: Config): Form {
  const settings = config.settings
  return form(input.action, t('assistantTool.updateSettings'), {
    description: t('assistantTool.updateSettingsHelp'),
    ready: Object.keys(input.values ?? {}).some(name => ['theme', 'closeBehavior', 'defaultRoot', 'proxyMode', 'proxyAddress'].includes(name)),
    fields: [
      options('theme', t('appearance.theme'), translatedOptions(themes)),
      options('closeBehavior', t('settings.onClose'), translatedOptions(closeBehaviors)),
      { name: 'defaultRoot', label: t('assistantTool.defaultFolder'), kind: 'directory', required: true },
      ...proxyFields(),
    ],
    values: {
      theme: input.values?.theme ?? settings.theme,
      closeBehavior: input.values?.closeBehavior ?? settings.closeBehavior,
      defaultRoot: input.values?.defaultRoot ?? settings.defaultRoot,
      ...proxyValues(settings.defaultProxy, input.values),
    },
    data: { configRevision: config.revision, input },
    submitLabel: t('settings.save'),
  })
}

async function readSnapshot(): Promise<Snapshot> {
  const snapshot = await native<Snapshot>({ action: 'snapshot' })
  await getManagerStore().acceptSnapshot(snapshot)
  return snapshot
}

function readableError(reason: unknown): string {
  if (reason instanceof Error) return reason.message
  if (typeof reason === 'object' && reason && 'message' in reason) return String(reason.message)
  return String(reason)
}

function diagnosticSummary(message: string | null | undefined): string | undefined {
  if (!message) return undefined
  if (message.includes('启动超时')) return t('assistantTool.startupTimedOut')
  if (message.includes('未检测到对应桌面应用')) return t('assistantTool.noDesktopApp')
  if (message.includes('启动前无法初始化实例资料目录')) return t('assistantTool.initFolderFailed')
  if (message.includes('启动前无法准备实例图标')) return t('assistantTool.initIconFailed')
  if (message.includes('资料目录')) return t('assistantTool.folderDiagnostic')
  if (message.includes('代理')) return t('assistantTool.proxyDiagnostic')
  if (message.includes('请求已提交')) return t('assistantTool.requestSubmitted')
}

function processResult(profile: Profile, snapshot: Snapshot): Result {
  const runtime = snapshot.profiles.find(({ id }) => id === profile.id)
  const processes = snapshot.processes.filter(({ profileId }) => profileId === profile.id)
  const usage = getManagerStore().metrics(profile.id)
  const state = runtime?.state ?? 'unknown'
  const { locale } = getPreferencesStore()
  return result(`${profile.name} · ${t(`status.${state}`)}`, {
    instanceId: profile.id, state, visible: runtime?.visible, sampledAt: snapshot.sampledAt,
    cpu: usage.cpu, memoryBytes: usage.memory, count: usage.count,
    app: profile.app, source: profile.source, proxyMode: profile.proxy.mode, appliedProxyMode: runtime?.appliedProxy?.mode,
    diagnostic: diagnosticSummary(runtime?.error), appearanceIssue: !!runtime?.appearanceError,
    processes: processes.map(({ name, role, cpu, memory, disk, network }) => ({ name, role, cpu, memory, disk, network })),
  }, [
    t('assistantTool.appType', { app: appLabels[profile.app] }),
    t('assistantTool.sampled', { date: new Date(snapshot.sampledAt).toLocaleString(locale) }),
    t('assistantTool.uptime', { duration: formatUptime(runtime?.startedAt, snapshot.sampledAt, locale) }),
    profile.note && t('assistantTool.note', { note: profile.note }),
    profile.root && t('assistantTool.dataFolder', { folder: profile.root }),
    profile.source !== 'default' && t('assistantTool.iconColor', { color: profile.color }),
    t('assistantTool.proxyModeAddress', { mode: t(proxyOptions[profile.proxy.mode]), address: profile.proxy.mode === 'manual' ? profile.proxy.url : '' }).trimEnd(),
    runtime?.proxy && t('assistantTool.currentProxy', { address: runtime.proxy }),
    ...processes.map(p => t('assistantTool.processDetails', { name: p.name, pid: p.pid, role: p.role, cpu: p.cpu == null ? '—' : p.cpu.toFixed(1) + '%', memory: formatBytes(p.memory), disk: formatRate(p.disk), network: formatRate(p.network) })),
    runtime?.error,
    runtime?.appearanceError,
    snapshot.ioSampling.message,
  ].filter(Boolean).join('\n'))
}

async function loadConfiguration(action: 'bootstrap' | 'restore'): Promise<Result> {
  const manager = getManagerStore()
  await manager.load(action)
  if (manager.error) throw new Error(manager.error)
  return result(action === 'restore' ? t('assistantTool.restored') : t('assistantTool.reloaded'), {
    instances: manager.profiles.length, installationVersion: manager.installations.chatgpt?.version ?? null,
    antigravityInstallationVersion: manager.installations.antigravity?.version ?? null,
    claudeInstallationVersion: manager.installations.claude?.version ?? null,
  }, ProfileAppSchema.options.map(app => manager.installations[app]?.path).filter(Boolean).join('\n'))
}

function acceptConfig(config: Config): void {
  const manager = getManagerStore()
  const parsed = parseConfig(config)
  if (manager.config && parsed.revision < manager.config.revision) return
  manager.config = parsed
  const preferences = getPreferencesStore()
  preferences.setTheme(parsed.settings.theme)
  preferences.setLocale(parsed.settings.locale)
  void manager.refreshLogs().catch(() => {})
  void manager.refresh()
}

function confirmation(action: AssistantAction, title: string, submitLabel: string, description: string, targetId?: string) {
  return form(action, title, { submitLabel, description, targetId })
}

async function readLogs(profile?: Profile): Promise<Result> {
  const entries = (await native<LogEntry[]>({ action: 'logs' }))
    .filter(log => !profile || log.profileId === profile.id)
    .slice(0, 15)
  const { locale } = getPreferencesStore()
  return result(t('assistantTool.readLogsCount', { count: entries.length }), entries.map(({ time, profileId, action, message }) => ({
    time, instanceId: profileId, action, diagnostic: diagnosticSummary(message),
  })), entries.map(({ time, action, message }) =>
    `${new Date(time).toLocaleString(locale)} · ${action} · ${message}`,
  ).join('\n'))
}

async function executeLifecycle(action: keyof typeof lifecycle, profile: Profile): Promise<Result> {
  const manager = getManagerStore()
  const item = lifecycle[action]
  const previous = manager.runtime(profile.id)
  const nativeResult = await native<NativeMessage>({ action: item.command, id: profile.id })
  const detail = nativeMessage(nativeResult)
  void manager.refreshLogs().catch(() => {})
  if (!['start', 'restart', 'stop', 'forceStop'].includes(item.command)) {
    await manager.refresh()
    return result(t('assistantTool.lifecycleCompleted', { action: t(item.label), name: profile.name }), { instanceId: profile.id }, detail)
  }
  const expectedState = ['start', 'restart'].includes(item.command) ? 'running' : 'stopped'
  const priorPid = item.command === 'restart' ? previous?.mainPid : undefined
  let runtime: Snapshot['profiles'][number] | undefined
  try {
    const snapshot = await readSnapshot()
    runtime = snapshot.profiles.find(({ id }) => id === profile.id)
  } catch {
    // The native operation was already submitted. The chat can follow subsequent monitor events.
  }
  const data = { instanceId: profile.id, expectedState, priorPid, state: runtime?.state }
  if (expectedState === 'stopped' && nativeResult.messageKey === 'native.instanceStopped') {
    return result(t('assistantTool.stopped', { name: profile.name }), data, detail)
  }
  if (runtime?.state === 'error') return result(t('assistantTool.startFailed', { name: profile.name }), data, runtime.error ?? undefined, 'error')
  if (runtime?.state === expectedState && (!priorPid || runtime.mainPid !== priorPid)) {
    return result(`${profile.name} · ${t(`status.${expectedState}`)}`, data, detail)
  }
  return result(t('assistantTool.lifecyclePending', { name: profile.name, action: t(item.label) }), data, detail, 'pending')
}

async function prepare(input: AssistantToolInput, bindConfig: boolean): Promise<AssistantPlan> {
  const plan = await buildActionPlan(input)
  if (!bindConfig) return plan
  if (plan.kind === 'form') {
    plan.data = { configRevision: getManagerStore().config?.revision, ...plan.data, input }
  } else if (plan.output.status === 'ok') {
    // A preflight can finish without an executable action, for example an empty chat list.
    plan.output.status = 'cancelled'
  }
  return plan
}

async function buildActionPlan(input: AssistantToolInput): Promise<AssistantPlan> {
  const manager = getManagerStore()
  const action = input.action
  const prefill = input.values
  if (action === 'refresh') return form(action, t('assistantTool.refresh'), { submitLabel: t('common.refresh') })
  if (action === 'restoreConfig') {
    if (!manager.backupAvailable) return result(t('assistantTool.noAssistantBackup'), undefined, manager.error, 'error')
    return confirmation(action, t('assistantTool.restoreBackup'), t('assistantTool.restore'), t('assistantTool.restoreHelp'))
  }
  if (action === 'exitManager') return confirmation(action, t('assistantTool.exit'), t('settings.quit'), t('assistantTool.exitHelp'))
  if (!manager.config) await loadConfiguration('bootstrap')
  const config = manager.config
  if (!config) throw new Error(t('assistantTool.configFailed'))

  switch (action) {
    case 'listInstances':
      return form(action, t('assistantTool.listInstances'), { submitLabel: t('assistantTool.query') })
    case 'getSettings':
      return form(action, t('assistantTool.getSettings'), { submitLabel: t('assistantTool.read') })
    case 'updateSettings':
      return settingsForm(input, config)
    case 'createInstance':
    case 'importInstance':
      return profileForm(input, config)
    case 'reorderInstances': {
      const ids = config.profiles.map(p => p.id)
      const proposed = prefill?.ids
      const order = proposed?.length === ids.length && new Set(proposed).size === ids.length && proposed.every(id => ids.includes(id)) ? proposed : ids
      return form(action, t('assistantTool.reorder'), {
        ready: order === proposed,
        fields: [{ name: 'ids', label: t('assistantTool.instanceOrder'), kind: 'order', options: instances(config.profiles) }],
        values: { ids: order }, submitLabel: t('assistantTool.saveOrder'),
      })
    }
    case 'readLogs':
      if (!input.target) return form(action, t('assistantTool.readGlobalLogs'), { submitLabel: t('assistantTool.read') })
      break
    case 'openFolder': {
      const folder = prefill?.folder ?? (input.target ? 'profile' : undefined)
      if (!folder) return form(action, t('assistantTool.chooseFolder'), {
        fields: [options('folder', t('assistantTool.folder'), translatedOptions(folders)), options('selectedId', t('instances.instance'), instances(config.profiles), {
          folder: ['profile'],
        })],
        values: { folder: 'logs' }, submitLabel: t('assistantTool.open'),
      })
      if (folder !== 'profile') return form(action, t('assistantTool.openNamedFolder', { folder: t(folders[folder]) }), {
        values: { folder }, submitLabel: t('assistantTool.openFolder'),
      })
      break
    }
    case 'checkProxy':
      if (!input.target) return proxyForm(input, config.settings.defaultProxy)
      break
  }

  const codex = action === 'listCodexChats' || action === 'openCodexChat' || action === 'newCodexChat'
  const availableProfiles = codex
    ? config.profiles.filter(profile => profile.app === 'chatgpt' && profile.source !== 'default')
    : config.profiles
  if (codex) {
    const targets = matchingProfiles(config.profiles, input.target)
    if (!availableProfiles.length || (targets.length && !targets.some(target => availableProfiles.includes(target)))) {
      return result(t('assistantTool.isolatedChatGptOnly'), undefined, undefined, 'error')
    }
  }
  const profile = targetFor(input, availableProfiles)
  if ('kind' in profile) return profile
  switch (action) {
    case 'inspectInstance':
      return form(action, t('assistantTool.inspect', { name: profile.name }), { targetId: profile.id, submitLabel: t('assistantTool.query') })
    case 'readLogs':
      return form(action, t('assistantTool.readInstanceLogs', { name: profile.name }), { targetId: profile.id, submitLabel: t('assistantTool.read') })
    case 'editInstance':
      return profileForm(input, config, profile)
    case 'removeInstance':
      return confirmation(action, t('assistantTool.removeInstance', { name: profile.name }), t('instances.removeManagement'), t('assistantTool.removeHelp'), profile.id)
    case 'startInstance':
    case 'focusInstance':
    case 'applyAppearance':
      return form(action, `${t(lifecycle[action].label)} ${profile.name}`, { submitLabel: t(lifecycle[action].label), targetId: profile.id })
    case 'stopInstance':
    case 'forceStopInstance':
    case 'restartInstance':
      return confirmation(action, `${t(lifecycle[action].label)} ${profile.name}`, t(lifecycle[action].label),
        profile.app === 'antigravity' && action === 'restartInstance'
          ? t('instances.restartTooltip')
          : t('assistantTool.interruptHelp'), profile.id)
    case 'openFolder':
      return form(action, t('assistantTool.openInstanceFolder', { name: profile.name }), {
        values: { folder: 'profile' }, submitLabel: t('assistantTool.openFolder'), targetId: profile.id,
      })
    case 'checkProxy':
      return proxyForm(input, profile.proxy, profile)
    case 'createShortcut':
      return form(action, t('assistantTool.createShortcut', { name: profile.name }), {
        fields: [{ name: 'name', label: t('instances.shortcutName'), kind: 'text', required: true }],
        values: { name: prefill?.name ?? profile.name },
        ready: !!prefill?.name?.trim(),
        data: { replace: prefill?.replace === true },
        targetId: profile.id,
        submitLabel: t('instances.createShortcut'),
      })
    case 'exportInstance': {
      const supportsDataOnly = profile.app !== 'chatgpt'
      if (!supportsDataOnly && prefill?.scope === 'data') {
        return result(t('assistantTool.exportDataOnlyUnavailable', { scope: t('migration.dataOnly') }), undefined, undefined, 'error')
      }
      const scopes = translatedOptions(exportScopes).filter(({ value }) => supportsDataOnly || value !== 'data')
      return form(action, t('assistantTool.export', { name: profile.name }), {
        description: t('assistantTool.exportHelp'),
        fields: [
          options('scope', t('assistantTool.exportScope'), scopes),
          { name: 'path', label: t('assistantTool.saveLocation'), kind: 'saveFile', required: true },
          { name: 'password', label: t('migration.password'), kind: 'password', required: true },
          { name: 'confirmPassword', label: t('migration.confirmPassword'), kind: 'password', required: true },
        ],
        values: { scope: prefill?.scope === 'instance' || prefill?.scope === 'data' ? prefill.scope : 'login', path: prefill?.path ?? '' },
        targetId: profile.id, submitLabel: t('assistantTool.exportButton'),
      })
    }
    case 'listCodexChats':
      return form(action, t('assistantTool.getChats', { name: profile.name }), { targetId: profile.id, submitLabel: t('assistantTool.read') })
    case 'openCodexChat': {
      const chats = await invoke<CodexChat[]>('assistant_recent_codex_chats', { id: profile.id })
      if (!chats.length) return result(t('assistantTool.noRecentChats', { name: profile.name }))
      const requested = prefill?.threadId?.trim()
      const matchingTitles = chats.filter(({ title }) => title === requested)
      const thread = requested === 'latest' ? chats[0]
        : chats.find(({ id }) => id === requested) ?? (matchingTitles.length === 1 ? matchingTitles[0] : undefined)
      return form(action, t('assistantTool.openChatTitle', { name: profile.name }), {
        fields: [options('threadId', t('assistantTool.recentChats'), chats.map(({ id, title, project }) => ({
          value: id, label: project ? `${title} · ${project}` : title,
        })))],
        values: thread ? { threadId: thread.id } : {},
        ready: !!thread,
        targetId: profile.id, submitLabel: t('assistantTool.openChat'),
      })
    }
    case 'newCodexChat':
      return form(action, t('assistantTool.newChatTitle', { name: profile.name }), { submitLabel: t('assistantTool.newChat'), targetId: profile.id })
    default:
      return result(t('assistantTool.unsupportedTool'), undefined, undefined, 'error')
  }
}

export async function prepareAssistantAction(input: unknown, authorized = false, authorize?: DesktopAuthorizer): Promise<AssistantPlan> {
  if (!desktop) return result(t('workspace.desktopRequired'), undefined, undefined, 'error')
  const parsed = parseAssistantToolInput(input)
  if (!parsed) return result(t('assistantTool.invalidParameters'), undefined, undefined, 'error')
  try {
    const plan = await prepare(parsed, !!authorize)
    return await dispatch(plan, authorized, authorize)
  } catch (reason) {
    const error = readableError(reason)
    return result(t('assistantTool.actionIncomplete'), { diagnostic: diagnosticSummary(error) }, error, 'error')
  }
}

function proxyForm(input: AssistantToolInput, proxy: ProxyConfig, profile?: Profile) {
  return form(input.action, profile ? t('assistantTool.checkInstanceProxy', { name: profile.name }) : t('assistantTool.checkProxy'), {
    ready: !!profile || !!input.values?.proxyMode || !!input.values?.proxyAddress,
    fields: proxyFields(), values: proxyValues(proxy, input.values), targetId: profile?.id, submitLabel: t('assistantTool.startCheck'),
  })
}

async function checkProxy(proxy: ProxyConfig, app?: Profile['app']): Promise<Result> {
  const response = await native<NativeMessage & { address: string | null }>({ action: 'checkProxy', proxy, app })
  return result(response.address ? t('assistantTool.proxyReachable') : t('assistantTool.directConnection'), { mode: proxy.mode, checkedPort: !!response.address },
    [response.address, nativeMessage(response)].filter(Boolean).join(' · '))
}

async function openFolder(target: 'profile' | 'data' | 'logs', id: string | null = null) {
  await native<NativeMessage>({ action: 'openFolder', target, id })
  return result(t('assistantTool.openedFolder'))
}

async function openCodex(profile: Profile, threadId: string | null) {
  await invoke('assistant_open_codex_thread', { id: profile.id, threadId })
  return result(threadId ? t('assistantTool.openChatRequested') : t('assistantTool.newChatRequested'), { instanceId: profile.id })
}

async function saveProfile(plan: Form, values: Values, run: ExecuteDesktopAction, current?: Profile): Promise<AssistantPlan> {
  const isImport = !current && (plan.action === 'importInstance' || values.source === 'migration')
  const source = current?.source ?? (isImport ? 'managed' : values.source)
  const app = current?.app ?? values.app ?? 'chatgpt'
  if (source === 'imported' && values.candidateRoot && !getManagerStore().candidates.some(
    candidate => candidate.root === values.candidateRoot && candidate.app === app,
  )) throw new Error(t('assistantTool.wrongFolderApp'))
  const profileInput = parseProfileInput({
    app,
    name: text(values, 'name', t('profile.name')),
    note: typeof values.note === 'string' ? values.note : '',
    color: source === 'default' ? current?.color ?? '#be185d' : values.color,
    source,
    root: current?.root ?? (source === 'default' ? '' : String(
      source === 'imported' && values.candidateRoot ? values.candidateRoot : values.root ?? '',
    ).trim()),
    proxy: proxyFrom(values),
  }, getPreferencesStore().locale)
  const request: Request = isImport ? {
    action: 'importInstance', app: profileInput.app, path: text(values, 'path', t('assistantTool.migrationPath')), password: migrationPassword(values),
    root: profileInput.root, name: profileInput.name, note: profileInput.note || undefined,
    color: profileInput.color === '#be185d' ? undefined : profileInput.color,
    proxy: profileInput.proxy, scope: values.scope === 'login' ? 'login' : 'package',
  } : { action: 'saveProfile', profile: profileInput, id: current?.id ?? null }
  const launchAfter = !current && values.launchAfter === true
  const parameters = request.action === 'importInstance'
    ? { profile: profileInput, path: request.path, scope: request.scope, passwordProvided: true, launchAfter }
    : { profile: profileInput, launchAfter }
  const defaultRoot = !profileInput.root && profileInput.source === 'managed' ? getManagerStore().config?.settings?.defaultRoot : undefined
  return run({ ...parameters, defaultRoot }, async () => {
    const { config, profile } = await native<{ config: Config; profile: Profile }>(request)
    acceptConfig(config)
    const saved = isImport ? t('assistantTool.imported') : current ? t('assistantTool.saved') : t('assistantTool.created')
    const message = t('assistantTool.namedResult', { action: saved, name: profile.name })
    if (launchAfter) {
      try {
        const startup = await executeLifecycle('startInstance', profile)
        return result(message + t('common.sentenceSeparator') + startup.output.message, startup.output.data, startup.details, startup.output.status)
      } catch (reason) {
        return result(t('assistantTool.launchFailed', { action: saved, name: profile.name }), { instanceId: profile.id }, readableError(reason), 'error')
      }
    }
    return result(message, { instanceId: profile.id })
  })
}

function fieldError(plan: Form, values: Values): string | undefined {
  for (const field of plan.fields) {
    if (!isAssistantFieldVisible(field, values)) continue
    const value = values[field.name]
    if (field.required && (value === undefined || (typeof value === 'string' && !value.trim()))) {
      return t('assistantTool.requiredField', { label: field.label })
    }
    if (field.kind === 'options' && value && !field.options?.some(option => option.value === value)) {
      return t('assistantTool.reselectField', { label: field.label })
    }
    if (field.kind === 'order' && (!Array.isArray(value) || value.length !== field.options?.length ||
        new Set(value).size !== value.length || !value.every(id => field.options?.some(option => option.value === id)))) {
      return t('assistantTool.incompleteOrder')
    }
  }
}

async function dispatch(plan: AssistantPlan, authorized: boolean, authorize?: DesktopAuthorizer): Promise<AssistantPlan> {
  if (plan.kind === 'result' || (!authorized && !(directQueries.has(plan.action) && !plan.fields.length))) return plan
  if (plan.fields.length && (!plan.ready || fieldError(plan, plan.values))) return plan
  return submitAssistantAction(plan, plan.values, authorized, authorize, false)
}

export async function submitAssistantAction(plan: Form, submitted: Values, authorized = false, authorize?: DesktopAuthorizer, confirmed = true): Promise<AssistantPlan> {
  const manager = getManagerStore()
  // A decision applies to this snapshot, including any values edited in the local form.
  const values: Values = Object.fromEntries(Object.entries(plan.fields.length ? { ...plan.values, ...submitted } : plan.values)
    .map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]))
  const invalid = fieldError(plan, values)
  if (invalid) throw new Error(invalid)
  if (plan.fields.some(({ name }) => name === 'selectedId') && plan.data?.input) {
    const target = text(values, 'selectedId', t('assistant.targetInstance'))
    if (!manager.profiles.some(({ id }) => id === target)) throw new Error(t('assistantTool.instanceChanged'))
    const resolved = await prepare({ ...plan.data.input, target }, !!authorize)
    return dispatch(resolved, authorized, authorize)
  }
  if (plan.data?.configRevision !== undefined && manager.config?.revision !== plan.data.configRevision && plan.data.input) {
    const refreshed = await prepare(plan.data.input, !!authorize)
    if (refreshed.kind === 'form') {
      refreshed.details = t('assistantTool.configChanged')
    }
    return refreshed
  }
  const selected = values.folder === 'profile' && typeof values.selectedId === 'string' ? values.selectedId : undefined
  const target = plan.targetId ?? selected
  const profile = target ? manager.profiles.find(({ id }) => id === target) : undefined
  if (target && !profile) throw new Error(t('assistantTool.missingInstance'))
  const run: ExecuteDesktopAction = async (parameters, start) => {
    if (!authorize) return start()
    const revision = manager.config?.revision
    const instance = profile && { id: profile.id, name: profile.name }
    const operation = { action: plan.action, target: instance, parameters }
    const scope = JSON.stringify(operation)
    const receipt = await authorize(operation, confirmed)
    if (receipt.decision === 'confirm') return { ...plan, values, description: plan.description ?? receipt.reason }
    const { approval } = receipt
    if (receipt.decision === 'deny' || !approval.approved) {
      return { kind: 'result', output: { status: 'cancelled', message: approval.reason, approval } }
    }
    if (Date.now() >= receipt.expiresAt || revision !== manager.config?.revision ||
        scope !== JSON.stringify(approval.audit?.operation) || scope !== JSON.stringify(operation)) {
      return { kind: 'result', output: { status: 'cancelled', message: t('assistantTool.staleApproval'), approval } }
    }
    try {
      const outcome = await start()
      if (outcome.kind === 'result') outcome.output.approval = approval
      return outcome
    } catch (cause) {
      const error = readableError(cause)
      return { kind: 'result', details: error, output: { status: 'error', message: t('assistantTool.actionIncomplete'), data: { diagnostic: diagnosticSummary(error) }, approval } }
    }
  }
  return execute(plan, values, run, profile)
}

async function execute(plan: Form, values: Values, run: ExecuteDesktopAction, profile?: Profile): Promise<AssistantPlan> {
  const manager = getManagerStore()
  const action = plan.action
  switch (action) {
    case 'refresh':
      return run({}, () => loadConfiguration('bootstrap'))
    case 'listInstances': {
      const profiles = manager.profiles.map(({ id, name, app, source }) => ({ id, name, app, source }))
      return run({}, async () => {
        const snapshot = await readSnapshot()
        const items = profiles.map(profile => ({ ...profile, state: snapshot.profiles.find(p => p.id === profile.id)?.state ?? 'unknown' }))
        return result(t('assistantTool.instanceCount', { count: items.length }), items,
          items.map(p => `${p.name} · ${appLabels[p.app]} · ${t(`status.${p.state}`)}`).join('\n'))
      })
    }
    case 'inspectInstance':
      return run({}, async () => processResult(profile!, await readSnapshot()))
    case 'readLogs':
      return run({ scope: profile ? 'instance' : 'global' }, () => readLogs(profile))
    case 'getSettings': {
      const { theme, closeBehavior, defaultProxy, defaultRoot } = manager.config!.settings
      return run({}, async () => result(t('assistantTool.settingsRead'), {
        theme, closeBehavior, proxyMode: defaultProxy.mode, installationVersion: manager.installations.chatgpt?.version ?? null,
        antigravityInstallationVersion: manager.installations.antigravity?.version ?? null,
        claudeInstallationVersion: manager.installations.claude?.version ?? null,
      }, [
        t('assistantTool.theme', { theme: t(themes[theme]) }), t('assistantTool.onClose', { behavior: t(closeBehaviors[closeBehavior]) }),
        t('assistantTool.defaultFolderDetails', { folder: defaultRoot }), t('assistantTool.defaultProxyDetails', { mode: t(proxyOptions[defaultProxy.mode]), address: defaultProxy.url }).trimEnd(),
        ...ProfileAppSchema.options.flatMap(app => [
          `${appLabels[app]} ${manager.installations[app]?.version ?? t('settings.notDetected')}`, manager.installations[app]?.path,
        ]),
        manager.dataDir && t('assistantTool.managerFolder', { folder: manager.dataDir }),
      ].filter(Boolean).join('\n')))
    }
    case 'restoreConfig':
      if (!manager.backupAvailable) throw new Error(t('assistantTool.noBackup'))
      return run({ dataDir: manager.dataDir }, () => loadConfiguration('restore'))
    case 'createInstance':
    case 'editInstance':
    case 'importInstance':
      return saveProfile(plan, values, run, profile)
    case 'reorderInstances': {
      if (!Array.isArray(values.ids)) throw new Error(t('assistantTool.noOrder'))
      const ids = values.ids
      return run({ ids }, async () => {
        acceptConfig(await native<Config>({ action: 'reorderProfiles', ids }))
        return result(t('assistantTool.orderSaved'))
      })
    }
    case 'updateSettings': {
      const settings = parseSettings({
        defaultRoot: text(values, 'defaultRoot', t('assistantTool.defaultFolder')), defaultProxy: proxyFrom(values),
        theme: values.theme, closeBehavior: values.closeBehavior, locale: manager.config!.settings.locale,
      }, getPreferencesStore().locale)
      return run({ settings }, async () => {
        acceptConfig(await native<Config>({ action: 'saveSettings', settings }))
        return result(t('assistantTool.settingsSaved'))
      })
    }
    case 'removeInstance':
      return run({}, async () => {
        acceptConfig(await native<Config>({ action: 'removeProfile', id: profile!.id }))
        return result(t('assistantTool.instanceRemoved', { name: profile!.name }))
      })
    case 'startInstance':
    case 'focusInstance':
    case 'applyAppearance':
    case 'stopInstance':
    case 'forceStopInstance':
    case 'restartInstance':
      return run({}, () => executeLifecycle(action, profile!))
    case 'checkProxy': {
      const proxy = proxyFrom(values)
      return run(profile ? { proxy, app: profile.app } : { proxy }, () => checkProxy(proxy, profile?.app))
    }
    case 'createShortcut': {
      const name = text(values, 'name', t('instances.shortcutName'))
      const replace = plan.data?.replace === true
      return run({ name, replace }, async () => {
        try {
          await native<NativeMessage>({ action: 'shortcut', id: profile!.id, name, replace })
          void manager.refreshLogs().catch(() => {})
          return result(t('assistantTool.shortcutCreated'))
        } catch (reason) {
          if (replace || !(reason instanceof NativeError) || reason.code !== 'SHORTCUT_EXISTS') throw reason
          return result(t('assistantTool.shortcutExists'), undefined, undefined, 'error')
        }
      })
    }
    case 'openFolder': {
      const target = v.parse(v.picklist(['profile', 'data', 'logs']), values.folder)
      const id = target === 'profile' ? profile?.id ?? text(values, 'selectedId', t('assistant.targetInstance')) : null
      const path = target === 'profile' ? profile?.root
        : target === 'logs' && manager.dataDir ? manager.dataDir.replace(/[\\/]+$/, '') + '\\logs' : manager.dataDir
      return run({ folder: target, path }, () => openFolder(target, id))
    }
    case 'exportInstance': {
      const path = text(values, 'path', t('assistantTool.saveLocation'))
      const password = migrationPassword(values, true)
      const scope = v.parse(v.picklist(['login', 'instance', 'data']), values.scope)
      return run({ path, scope, passwordProvided: true }, async () => {
        try {
          const response = await native<NativeMessage & { path?: string }>({ action: 'exportInstance', id: profile!.id, path, password, scope })
          void manager.refreshLogs().catch(() => {})
          return result(t('assistantTool.exported'), { instanceId: profile!.id, scope },
            [nativeMessage(response), response.path ?? path].filter(Boolean).join('\n'))
        } catch (cause) {
          if (cause instanceof NativeError && cause.code === 'DESKTOP_FULL_CREDENTIALS_UNAVAILABLE') {
            const message = t('assistantTool.fullExportCredentialsUnavailable', { scope: t('migration.dataOnly') })
            return result(message, { code: cause.code }, cause.message, 'error')
          }
          throw cause
        }
      })
    }
    case 'listCodexChats':
      return run({}, async () => {
        const chats = await invoke<CodexChat[]>('assistant_recent_codex_chats', { id: profile!.id })
        return result(t('assistantTool.chatCount', { name: profile!.name, count: chats.length }),
          { instanceId: profile!.id, threadIds: chats.map(({ id }) => id) },
          chats.map(({ title, project }) => project ? `${title} · ${project}` : title).join('\n'))
      })
    case 'openCodexChat': {
      const threadId = text(values, 'threadId', t('assistantTool.conversation'))
      const field = plan.fields.find(({ name }) => name === 'threadId')
      if (!field?.options?.some(({ value }) => value === threadId)) throw new Error(t('assistantTool.chooseConversation'))
      return run({ threadId }, () => openCodex(profile!, threadId))
    }
    case 'newCodexChat':
      return run({}, () => openCodex(profile!, null))
    case 'exitManager':
      return run({}, async () => {
        await invoke('exit_manager')
        return result(t('assistantTool.exitRequested'))
      })
    default:
      return result(t('assistantTool.alreadyComplete'), undefined, undefined, 'error')
  }
}
