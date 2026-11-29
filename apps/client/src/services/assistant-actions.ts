import { invoke } from '@tauri-apps/api/core'
import {
  appLabels, formatBytes, formatRate, formatUptime, parseConfig, parseProfileInput, parseSettings, ProfileAppSchema, ProxySchema, proxyLabels, stateLabels,
  type Config, type LogEntry, type Profile, type ProxyConfig, type Request, type Snapshot,
} from '@multi-awe/shared'
import {
  parseAssistantToolInput, type AssistantAction, type AssistantApproval, type AssistantToolInput,
  type DesktopApprovalResponse, type DesktopOperation,
} from '@multi-awe/shared/assistant'
import * as v from 'valibot'
import { desktop, native, NativeError } from '@/services/native'
import { getManagerStore } from '@/stores/manager'
import { getPreferencesStore } from '@/stores/preferences'
import { suggestProfileName } from '@/lib/profile-name'

export type AssistantValue = string | boolean | string[]
type Values = Record<string, AssistantValue>
type Option = { value: string; label: string }

export type AssistantField = {
  name: string
  label: string
  kind: 'text' | 'password' | 'textarea' | 'checkbox' | 'options' | 'directory' | 'openFile' | 'saveFile' | 'order' | 'color'
  required?: boolean
  options?: Option[]
  visibleWhen?: { name: string; values: string[] }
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
type NativeMessage = { message: string; path?: string }

const lifecycle = {
  startInstance: { command: 'start', label: '启动' },
  focusInstance: { command: 'focus', label: '定位' },
  stopInstance: { command: 'stop', label: '停止' },
  restartInstance: { command: 'restart', label: '重启' },
  forceStopInstance: { command: 'forceStop', label: '强制结束' },
  applyAppearance: { command: 'applyAppearance', label: '重新应用外观' },
} as const
const directQueries = new Set<AssistantAction>(['listInstances', 'inspectInstance', 'readLogs', 'refresh', 'getSettings', 'listCodexChats'])

const proxyOptions = Object.entries(proxyLabels).map(([value, label]) => ({ value, label }))
const appOptions = Object.entries(appLabels).map(([value, label]) => ({ value, label }))
const sourceOptions = [
  { value: 'managed', label: '新建独立实例' },
  { value: 'default', label: '系统默认实例' },
  { value: 'imported', label: '接入已有资料' },
  { value: 'migration', label: '导入 ChatGPT 迁移包' },
]
const exportScopes = [
  { value: 'login', label: '仅登录状态' },
  { value: 'instance', label: '登录状态和资料' },
]
const importScopes = [
  { value: 'package', label: '按迁移包内容' },
  { value: 'login', label: '仅登录状态' },
]
const folders = [
  { value: 'profile', label: '实例资料目录' },
  { value: 'data', label: '管理器配置目录' },
  { value: 'logs', label: '管理器日志目录' },
]
const themes = [
  { value: 'auto', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]
const closeBehaviors = [
  { value: 'tray', label: '隐藏到托盘' },
  { value: 'exit', label: '退出管理器' },
]

function result(message: string, data?: unknown, details?: string, status: AssistantToolOutput['status'] = 'ok'): Result {
  return { kind: 'result', output: { status, message, data }, details }
}

function form(action: AssistantAction, title: string, formOptions: Partial<Omit<Form, 'kind' | 'action' | 'title'>> = {}): Form {
  return { kind: 'form', action, title, submitLabel: '继续', fields: [], values: {}, ...formOptions }
}

function options(name: string, label: string, choices: Option[], visibleWhen?: AssistantField['visibleWhen']): AssistantField {
  return { name, label, kind: 'options', options: choices, required: true, visibleWhen }
}

function instances(profiles: Profile[]): Option[] {
  return profiles.map(({ id, name, source }) => ({
    value: id,
    label: source === 'default' ? `${name}（系统默认）` : name,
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
  if (profiles.length === 0) throw new Error('当前没有可选实例。')
  return form(input.action, '选择实例', {
    description: input.target?.trim() ? '请选择这次操作的目标实例。' : undefined,
    fields: [options('selectedId', '目标实例', instances(matches.length ? matches : profiles))],
    data: { input },
  })
}

function proxyFields(visibleWhen?: AssistantField['visibleWhen']): AssistantField[] {
  return [
    options('proxyMode', '代理模式', proxyOptions, visibleWhen),
    { name: 'proxyAddress', label: 'HTTP 代理地址', kind: 'text', required: true,
      visibleWhen: { name: 'proxyMode', values: ['manual'] } },
  ]
}

function proxyValues(proxy: ProxyConfig, input?: AssistantToolInput['values']): Values {
  const mode = input?.proxyMode ?? (input?.proxyAddress ? 'manual' : proxy.mode)
  return { proxyMode: mode, proxyAddress: input?.proxyAddress ?? proxy.url }
}

function proxyFrom(values: Values): ProxyConfig {
  return v.parse(ProxySchema, {
    mode: values.proxyMode, url: values.proxyMode === 'manual' ? String(values.proxyAddress ?? '').trim() : '',
  })
}

function text(values: Values, name: string, label: string): string {
  const value = values[name]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`请填写${label}。`)
  return value.trim()
}

function migrationPassword(values: Values, confirm = false): string {
  const password = typeof values.password === 'string' ? values.password : ''
  if ([...password].length < 6 || [...password].length > 1024) {
    throw new Error('迁移包密码须为 6 到 1024 个字符。')
  }
  if (confirm && password !== values.confirmPassword) throw new Error('两次输入的密码不一致。')
  return password
}

function profileForm(input: AssistantToolInput, config: Config, profile?: Profile): Form {
  const prefill = input.values
  const source = profile?.source ?? (input.action === 'importInstance' ? 'migration' : prefill?.source ?? 'managed')
  const app = source === 'migration' ? 'chatgpt' : profile?.app ?? prefill?.app ?? 'chatgpt'
  const choosingSource = !profile && input.action !== 'importInstance'
  const showRoot = { name: 'source', values: ['managed', 'migration', 'imported'] }
  const showMigration = { name: 'source', values: ['migration'] }
  const candidates = getManagerStore().candidates
    .filter(({ root }) => !config.profiles.some(p => p.root.toLowerCase() === root.toLowerCase()))
    .map(({ app, name, root }) => ({ value: root, label: appLabels[app] + ' · ' + name }))
  const fields: AssistantField[] = [
    ...(choosingSource ? [options('app', '应用类型', appOptions), options('source', '实例来源', sourceOptions)] : []),
    { name: 'name', label: '实例名称', kind: 'text', required: true },
    { name: 'note', label: '账号备注', kind: 'textarea' },
    { name: 'color', label: '图标颜色', kind: 'color', visibleWhen: showRoot },
    ...(!profile ? [
      ...(candidates.length ? [{
        ...options('candidateRoot', '检测到的资料', [{ value: '', label: '自行指定目录' }, ...candidates], {
          name: 'source', values: ['imported'],
        }), required: false,
      }] : []),
      { name: 'root', label: '资料目录', kind: 'directory', visibleWhen: showRoot } as const,
      options('scope', '导入范围', importScopes, showMigration),
      { name: 'path', label: '迁移包', kind: 'openFile', required: true, visibleWhen: showMigration } as const,
      { name: 'password', label: '迁移包密码', kind: 'password', required: true, visibleWhen: showMigration } as const,
      { name: 'launchAfter', label: '完成后启动', kind: 'checkbox' } as const,
    ] : []),
    ...proxyFields(showRoot),
  ]
  if (source === 'default' && profile) {
    return form(input.action, `编辑 ${profile.name}`, {
      fields: fields.filter(({ name }) => ['name', 'note'].includes(name)),
      values: { name: prefill?.name ?? profile.name, note: prefill?.note ?? profile.note },
      targetId: profile.id,
      ready: prefill?.name !== undefined || prefill?.note !== undefined,
      data: { configRevision: config.revision, input },
      submitLabel: '保存',
    })
  }
  return form(input.action, profile ? `编辑 ${profile.name}` : input.action === 'importInstance' ? '导入实例' : '添加实例', {
    description: !profile ? '新建或导入时，留空资料目录可使用默认位置。' : undefined,
    targetId: profile?.id,
    ready: profile
      ? Object.keys(prefill ?? {}).some(name => ['name', 'note', 'color', 'proxyMode', 'proxyAddress'].includes(name))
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
    submitLabel: profile ? '保存' : '确认添加',
  })
}

function settingsForm(input: AssistantToolInput, config: Config): Form {
  const settings = config.settings
  return form(input.action, '修改全局设置', {
    description: '保存管理器全局设置，新的默认值可影响多个实例。',
    ready: Object.keys(input.values ?? {}).some(name => ['theme', 'closeBehavior', 'defaultRoot', 'proxyMode', 'proxyAddress'].includes(name)),
    fields: [
      options('theme', '界面主题', themes),
      options('closeBehavior', '关闭窗口时', closeBehaviors),
      { name: 'defaultRoot', label: '默认资料目录', kind: 'directory', required: true },
      ...proxyFields(),
    ],
    values: {
      theme: input.values?.theme ?? settings.theme,
      closeBehavior: input.values?.closeBehavior ?? settings.closeBehavior,
      defaultRoot: input.values?.defaultRoot ?? settings.defaultRoot,
      ...proxyValues(settings.defaultProxy, input.values),
    },
    data: { configRevision: config.revision, input },
    submitLabel: '保存设置',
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
  if (message.includes('启动超时')) return '启动超时，未发现实例主进程'
  if (message.includes('未检测到对应桌面应用')) return '未检测到对应桌面应用'
  if (message.includes('启动前无法初始化实例资料目录')) return '无法初始化实例资料目录'
  if (message.includes('启动前无法准备实例图标')) return '无法准备启动所需的实例图标'
  if (message.includes('资料目录')) return '记录涉及实例资料目录'
  if (message.includes('代理')) return '记录涉及代理配置或连接'
  if (message.includes('请求已提交')) return '本机请求已提交'
}

function processResult(profile: Profile, snapshot: Snapshot): Result {
  const runtime = snapshot.profiles.find(({ id }) => id === profile.id)
  const processes = snapshot.processes.filter(({ profileId }) => profileId === profile.id)
  const usage = getManagerStore().metrics(profile.id)
  const state = runtime?.state ?? 'unknown'
  return result(`${profile.name} · ${stateLabels[state]}`, {
    instanceId: profile.id, state, visible: runtime?.visible, sampledAt: snapshot.sampledAt,
    cpu: usage.cpu, memoryBytes: usage.memory, count: usage.count,
    app: profile.app, source: profile.source, proxyMode: profile.proxy.mode, appliedProxyMode: runtime?.appliedProxy?.mode,
    diagnostic: diagnosticSummary(runtime?.error), appearanceIssue: !!runtime?.appearanceError,
    processes: processes.map(({ name, role, cpu, memory, disk, network }) => ({ name, role, cpu, memory, disk, network })),
  }, [
    '应用类型 ' + appLabels[profile.app],
    `已采样 ${new Date(snapshot.sampledAt).toLocaleString()}`,
    `运行时长 ${formatUptime(runtime?.startedAt, snapshot.sampledAt)}`,
    profile.note && `备注 ${profile.note}`,
    profile.root && `资料目录 ${profile.root}`,
    profile.source !== 'default' && `图标颜色 ${profile.color}`,
    `代理配置 ${proxyLabels[profile.proxy.mode]} ${profile.proxy.url}`.trimEnd(),
    runtime?.proxy && `当前代理 ${runtime.proxy}`,
    ...processes.map(p => `${p.name} · PID ${p.pid} · ${p.role} · CPU ${p.cpu == null ? '—' : p.cpu.toFixed(1) + '%'} · 内存 ${formatBytes(p.memory)} · 磁盘 ${formatRate(p.disk)} · 网络 ${formatRate(p.network)}`),
    runtime?.error,
    runtime?.appearanceError,
    snapshot.ioSampling.message,
  ].filter(Boolean).join('\n'))
}

async function loadConfiguration(action: 'bootstrap' | 'restore'): Promise<Result> {
  const manager = getManagerStore()
  await manager.load(action)
  if (manager.error) throw new Error(manager.error)
  return result(action === 'restore' ? '已恢复管理器配置。' : '已重新读取配置和安装信息。', {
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
  getPreferencesStore().setTheme(parsed.settings.theme)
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
  return result(`已读取 ${entries.length} 条操作记录。`, entries.map(({ time, profileId, action, message }) => ({
    time, instanceId: profileId, action, diagnostic: diagnosticSummary(message),
  })), entries.map(({ time, action, message }) =>
    `${new Date(time).toLocaleString()} · ${action} · ${message}`,
  ).join('\n'))
}

async function executeLifecycle(action: keyof typeof lifecycle, profile: Profile): Promise<Result> {
  const manager = getManagerStore()
  const item = lifecycle[action]
  const previous = manager.runtime(profile.id)
  const nativeResult = await native<NativeMessage>({ action: item.command, id: profile.id })
  void manager.refreshLogs().catch(() => {})
  if (!['start', 'restart', 'stop', 'forceStop'].includes(item.command)) {
    await manager.refresh()
    return result(`已${item.label} ${profile.name}。`, { instanceId: profile.id }, nativeResult.message)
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
  if (expectedState === 'stopped' && nativeResult.message === '实例已停止。') {
    return result(`${profile.name} · 已停止`, data, nativeResult.message)
  }
  if (runtime?.state === 'error') return result(`${profile.name} 报告启动失败。`, data, runtime.error ?? undefined, 'error')
  if (runtime?.state === expectedState && (!priorPid || runtime.mainPid !== priorPid)) {
    return result(`${profile.name} · ${stateLabels[expectedState]}`, data, nativeResult.message)
  }
  return result(`${profile.name} 的${item.label}请求已提交，正在等待运行状态确认。`, data, nativeResult.message, 'pending')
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
  if (action === 'refresh') return form(action, '刷新配置和安装信息', { submitLabel: '刷新' })
  if (action === 'restoreConfig') {
    if (!manager.backupAvailable) return result('当前没有可在助手中恢复的配置备份。', undefined, manager.error, 'error')
    return confirmation(action, '从备份恢复管理器配置', '恢复配置', '使用可用备份恢复实例列表和设置。')
  }
  if (action === 'exitManager') return confirmation(action, '退出 MultiAWE', '退出管理器', '管理器将退出，已运行的实例继续运行。')
  if (!manager.config) await loadConfiguration('bootstrap')
  const config = manager.config
  if (!config) throw new Error('无法读取管理器配置。')

  switch (action) {
    case 'listInstances':
      return form(action, '查询实例列表和运行状态', { submitLabel: '查询' })
    case 'getSettings':
      return form(action, '读取全局设置', { submitLabel: '读取' })
    case 'updateSettings':
      return settingsForm(input, config)
    case 'createInstance':
    case 'importInstance':
      return profileForm(input, config)
    case 'reorderInstances': {
      const ids = config.profiles.map(p => p.id)
      const proposed = prefill?.ids
      const order = proposed?.length === ids.length && new Set(proposed).size === ids.length && proposed.every(id => ids.includes(id)) ? proposed : ids
      return form(action, '调整实例顺序', {
        ready: order === proposed,
        fields: [{ name: 'ids', label: '实例顺序', kind: 'order', options: instances(config.profiles) }],
        values: { ids: order }, submitLabel: '保存顺序',
      })
    }
    case 'readLogs':
      if (!input.target) return form(action, '读取全局操作记录', { submitLabel: '读取' })
      break
    case 'openFolder': {
      const folder = prefill?.folder ?? (input.target ? 'profile' : undefined)
      if (!folder) return form(action, '选择要打开的目录', {
        fields: [options('folder', '目录', folders), options('selectedId', '实例', instances(config.profiles), {
          name: 'folder', values: ['profile'],
        })],
        values: { folder: 'logs' }, submitLabel: '打开',
      })
      if (folder !== 'profile') return form(action, `打开${folders.find(item => item.value === folder)?.label}`, {
        values: { folder }, submitLabel: '打开目录',
      })
      break
    }
    case 'checkProxy':
      if (!input.target) return proxyForm(input, config.settings.defaultProxy)
      break
  }

  const codex = action === 'listCodexChats' || action === 'openCodexChat' || action === 'newCodexChat'
  const availableProfiles = codex || action === 'exportInstance'
    ? config.profiles.filter(profile => profile.app === 'chatgpt' && (!codex || profile.source !== 'default'))
    : config.profiles
  if (availableProfiles !== config.profiles) {
    const targets = matchingProfiles(config.profiles, input.target)
    if (!availableProfiles.length || (targets.length && !targets.some(target => availableProfiles.includes(target)))) {
      return result(codex ? '此操作适用于独立 ChatGPT 实例。' : '此操作适用于 ChatGPT 实例。', undefined, undefined, 'error')
    }
  }
  const profile = targetFor(input, availableProfiles)
  if ('kind' in profile) return profile
  switch (action) {
    case 'inspectInstance':
      return form(action, `查询 ${profile.name} 的运行状态`, { targetId: profile.id, submitLabel: '查询' })
    case 'readLogs':
      return form(action, `读取 ${profile.name} 的操作记录`, { targetId: profile.id, submitLabel: '读取' })
    case 'editInstance':
      return profileForm(input, config, profile)
    case 'removeInstance':
      return confirmation(action, `移除 ${profile.name}`, '移除管理记录', '移除实例管理记录，保留原资料。', profile.id)
    case 'startInstance':
    case 'focusInstance':
    case 'applyAppearance':
      return form(action, `${lifecycle[action].label} ${profile.name}`, { submitLabel: lifecycle[action].label, targetId: profile.id })
    case 'stopInstance':
    case 'forceStopInstance':
    case 'restartInstance':
      return confirmation(action, `${lifecycle[action].label} ${profile.name}`, lifecycle[action].label,
        profile.app === 'antigravity' && action === 'restartInstance'
          ? '先尝试关闭窗口，必要时结束实例进程，确认退出后再启动。'
          : '实例中正在进行的任务可能中断。', profile.id)
    case 'openFolder':
      return form(action, `打开 ${profile.name} 的资料目录`, {
        values: { folder: 'profile' }, submitLabel: '打开目录', targetId: profile.id,
      })
    case 'checkProxy':
      return proxyForm(input, profile.proxy, profile)
    case 'createShortcut':
      return form(action, `为 ${profile.name} 创建快捷方式`, {
        fields: [{ name: 'name', label: '快捷方式名称', kind: 'text', required: true }],
        values: { name: prefill?.name ?? profile.name },
        ready: !!prefill?.name?.trim(),
        data: { replace: prefill?.replace === true },
        targetId: profile.id,
        submitLabel: '创建快捷方式',
      })
    case 'exportInstance':
      return form(action, `导出 ${profile.name}`, {
        description: '将所选范围内的实例资料写入指定迁移包。',
        fields: [
          options('scope', '导出范围', exportScopes),
          { name: 'path', label: '保存位置', kind: 'saveFile', required: true },
          { name: 'password', label: '迁移包密码', kind: 'password', required: true },
          { name: 'confirmPassword', label: '确认密码', kind: 'password', required: true },
        ],
        values: { scope: prefill?.scope === 'instance' ? 'instance' : 'login', path: prefill?.path ?? '' },
        targetId: profile.id, submitLabel: '导出',
      })
    case 'listCodexChats':
      return form(action, `读取 ${profile.name} 的近期 Codex 会话`, { targetId: profile.id, submitLabel: '读取' })
    case 'openCodexChat': {
      const chats = await invoke<CodexChat[]>('assistant_recent_codex_chats', { id: profile.id })
      if (!chats.length) return result(`${profile.name} 暂无可打开的近期会话。`)
      const requested = prefill?.threadId?.trim()
      const matchingTitles = chats.filter(({ title }) => title === requested)
      const thread = requested === 'latest' ? chats[0]
        : chats.find(({ id }) => id === requested) ?? (matchingTitles.length === 1 ? matchingTitles[0] : undefined)
      return form(action, `打开 ${profile.name} 的会话`, {
        fields: [options('threadId', '近期 Codex 会话', chats.map(({ id, title, project }) => ({
          value: id, label: project ? `${title} · ${project}` : title,
        })))],
        values: thread ? { threadId: thread.id } : {},
        ready: !!thread,
        targetId: profile.id, submitLabel: '打开会话',
      })
    }
    case 'newCodexChat':
      return form(action, `在 ${profile.name} 中新建 Codex 会话`, { submitLabel: '新建会话', targetId: profile.id })
    default:
      return result('当前操作需要一个受支持的工具。', undefined, undefined, 'error')
  }
}

export async function prepareAssistantAction(input: unknown, authorized = false, authorize?: DesktopAuthorizer): Promise<AssistantPlan> {
  if (!desktop) return result('请在 MultiAWE 桌面应用中使用本机管理功能。', undefined, undefined, 'error')
  const parsed = parseAssistantToolInput(input)
  if (!parsed) return result('助手收到的操作参数无效。', undefined, undefined, 'error')
  try {
    const plan = await prepare(parsed, !!authorize)
    return await dispatch(plan, authorized, authorize)
  } catch (reason) {
    const error = readableError(reason)
    return result('本机操作未完成。', { diagnostic: diagnosticSummary(error) }, error, 'error')
  }
}

function proxyForm(input: AssistantToolInput, proxy: ProxyConfig, profile?: Profile) {
  return form(input.action, profile ? `检查 ${profile.name} 的代理` : '检查代理连接', {
    ready: !!profile || !!input.values?.proxyMode || !!input.values?.proxyAddress,
    fields: proxyFields(), values: proxyValues(proxy, input.values), targetId: profile?.id, submitLabel: '开始检查',
  })
}

async function checkProxy(proxy: ProxyConfig, app?: Profile['app']): Promise<Result> {
  const response = await native<NativeMessage & { address: string | null }>({ action: 'checkProxy', proxy, app })
  return result(response.address ? '代理 TCP 端口可达。' : '当前配置为直连。', { mode: proxy.mode, checkedPort: !!response.address },
    [response.address, response.message].filter(Boolean).join(' · '))
}

async function openFolder(target: 'profile' | 'data' | 'logs', id: string | null = null) {
  await native<NativeMessage>({ action: 'openFolder', target, id })
  return result('已打开所选目录。')
}

async function openCodex(profile: Profile, threadId: string | null) {
  await invoke('assistant_open_codex_thread', { id: profile.id, threadId })
  return result(threadId ? '已提交打开 Codex 会话的请求。' : '已提交新建 Codex 会话的请求。', { instanceId: profile.id })
}

async function saveProfile(plan: Form, values: Values, run: ExecuteDesktopAction, current?: Profile): Promise<AssistantPlan> {
  const isImport = !current && (plan.action === 'importInstance' || values.source === 'migration')
  const source = current?.source ?? (isImport ? 'managed' : values.source)
  const app = current?.app ?? values.app ?? 'chatgpt'
  if (isImport && app !== 'chatgpt') throw new Error('迁移包导入仅适用于 ChatGPT。')
  if (source === 'imported' && values.candidateRoot && !getManagerStore().candidates.some(
    candidate => candidate.root === values.candidateRoot && candidate.app === app,
  )) throw new Error('所选资料目录与应用类型不符。')
  const profileInput = parseProfileInput({
    app,
    name: text(values, 'name', '实例名称'),
    note: typeof values.note === 'string' ? values.note : '',
    color: source === 'default' ? current?.color ?? '#be185d' : values.color,
    source,
    root: current?.root ?? (source === 'default' ? '' : String(
      source === 'imported' && values.candidateRoot ? values.candidateRoot : values.root ?? '',
    ).trim()),
    proxy: source === 'default' ? { mode: 'system', url: '' } : proxyFrom(values),
  })
  const request: Request = isImport ? {
    action: 'importInstance', path: text(values, 'path', '迁移包路径'), password: migrationPassword(values),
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
    const saved = isImport ? '已导入' : current ? '已保存' : '已创建'
    if (launchAfter) {
      try {
        const startup = await executeLifecycle('startInstance', profile)
        return result(`${saved} ${profile.name}。${startup.output.message}`, startup.output.data, startup.details, startup.output.status)
      } catch (reason) {
        return result(`${saved} ${profile.name}，启动请求失败。`, { instanceId: profile.id }, readableError(reason), 'error')
      }
    }
    return result(`${saved} ${profile.name}。`, { instanceId: profile.id })
  })
}

function fieldError(plan: Form, values: Values): string | undefined {
  for (const field of plan.fields) {
    if (field.visibleWhen && !field.visibleWhen.values.includes(String(values[field.visibleWhen.name]))) continue
    const value = values[field.name]
    if (field.required && (value === undefined || (typeof value === 'string' && !value.trim()))) {
      return `请填写或选择${field.label}。`
    }
    if (field.kind === 'options' && value && !field.options?.some(option => option.value === value)) {
      return `请重新选择${field.label}。`
    }
    if (field.kind === 'order' && (!Array.isArray(value) || value.length !== field.options?.length ||
        new Set(value).size !== value.length || !value.every(id => field.options?.some(option => option.value === id)))) {
      return '请选择完整的实例顺序。'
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
    const target = text(values, 'selectedId', '目标实例')
    if (!manager.profiles.some(({ id }) => id === target)) throw new Error('所选实例已变化，请重新选择。')
    const resolved = await prepare({ ...plan.data.input, target }, !!authorize)
    return dispatch(resolved, authorized, authorize)
  }
  if (plan.data?.configRevision !== undefined && manager.config?.revision !== plan.data.configRevision && plan.data.input) {
    const refreshed = await prepare(plan.data.input, !!authorize)
    if (refreshed.kind === 'form') {
      refreshed.details = '配置已发生变化，请核对最新参数后提交。'
    }
    return refreshed
  }
  const selected = values.folder === 'profile' && typeof values.selectedId === 'string' ? values.selectedId : undefined
  const target = plan.targetId ?? selected
  const profile = target ? manager.profiles.find(({ id }) => id === target) : undefined
  if (target && !profile) throw new Error('实例不存在，可能已被移除。')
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
      return { kind: 'result', output: { status: 'cancelled', message: '审批已失效或执行参数已变化，请按最新参数重新发起操作。', approval } }
    }
    try {
      const outcome = await start()
      if (outcome.kind === 'result') outcome.output.approval = approval
      return outcome
    } catch (cause) {
      const error = readableError(cause)
      return { kind: 'result', details: error, output: { status: 'error', message: '本机操作未完成。', data: { diagnostic: diagnosticSummary(error) }, approval } }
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
        return result(`共 ${items.length} 个实例。`, items, items.map(p => `${p.name} · ${appLabels[p.app]} · ${stateLabels[p.state]}`).join('\n'))
      })
    }
    case 'inspectInstance':
      return run({}, async () => processResult(profile!, await readSnapshot()))
    case 'readLogs':
      return run({ scope: profile ? 'instance' : 'global' }, () => readLogs(profile))
    case 'getSettings': {
      const { theme, closeBehavior, defaultProxy, defaultRoot } = manager.config!.settings
      return run({}, async () => result('已读取全局设置。', {
        theme, closeBehavior, proxyMode: defaultProxy.mode, installationVersion: manager.installations.chatgpt?.version ?? null,
        antigravityInstallationVersion: manager.installations.antigravity?.version ?? null,
        claudeInstallationVersion: manager.installations.claude?.version ?? null,
      }, [
        `主题 ${themes.find(t => t.value === theme)?.label}`, `关闭窗口 ${closeBehaviors.find(t => t.value === closeBehavior)?.label}`,
        `默认资料目录 ${defaultRoot}`, `默认代理 ${proxyLabels[defaultProxy.mode]} ${defaultProxy.url}`.trimEnd(),
        ...ProfileAppSchema.options.flatMap(app => [
          `${appLabels[app]} ${manager.installations[app]?.version ?? '未检测到'}`, manager.installations[app]?.path,
        ]),
        manager.dataDir && `管理器目录 ${manager.dataDir}`,
      ].filter(Boolean).join('\n')))
    }
    case 'restoreConfig':
      if (!manager.backupAvailable) throw new Error('当前没有可恢复的配置备份。')
      return run({ dataDir: manager.dataDir }, () => loadConfiguration('restore'))
    case 'createInstance':
    case 'editInstance':
    case 'importInstance':
      return saveProfile(plan, values, run, profile)
    case 'reorderInstances': {
      if (!Array.isArray(values.ids)) throw new Error('请选择实例顺序。')
      const ids = values.ids
      return run({ ids }, async () => {
        acceptConfig(await native<Config>({ action: 'reorderProfiles', ids }))
        return result('已保存实例顺序。')
      })
    }
    case 'updateSettings': {
      const settings = parseSettings({
        defaultRoot: text(values, 'defaultRoot', '默认资料目录'), defaultProxy: proxyFrom(values),
        theme: values.theme, closeBehavior: values.closeBehavior,
      })
      return run({ settings }, async () => {
        acceptConfig(await native<Config>({ action: 'saveSettings', settings }))
        return result('已保存全局设置。')
      })
    }
    case 'removeInstance':
      return run({}, async () => {
        acceptConfig(await native<Config>({ action: 'removeProfile', id: profile!.id }))
        return result(`已移除 ${profile!.name} 的管理记录，原资料已保留。`)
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
      const name = text(values, 'name', '快捷方式名称')
      const replace = plan.data?.replace === true
      return run({ name, replace }, async () => {
        try {
          await native<NativeMessage>({ action: 'shortcut', id: profile!.id, name, replace })
          void manager.refreshLogs().catch(() => {})
          return result('桌面快捷方式已创建。')
        } catch (reason) {
          if (replace || !(reason instanceof NativeError) || reason.code !== 'SHORTCUT_EXISTS') throw reason
          return result('同名快捷方式已存在。要覆盖它，请重新调用并指定 replace。', undefined, undefined, 'error')
        }
      })
    }
    case 'openFolder': {
      const target = v.parse(v.picklist(['profile', 'data', 'logs']), values.folder)
      const id = target === 'profile' ? profile?.id ?? text(values, 'selectedId', '目标实例') : null
      const path = target === 'profile' ? profile?.root
        : target === 'logs' && manager.dataDir ? manager.dataDir.replace(/[\\/]+$/, '') + '\\logs' : manager.dataDir
      return run({ folder: target, path }, () => openFolder(target, id))
    }
    case 'exportInstance': {
      const path = text(values, 'path', '保存位置')
      const password = migrationPassword(values, true)
      const scope = v.parse(v.picklist(['login', 'instance']), values.scope)
      return run({ path, scope, passwordProvided: true }, async () => {
        const response = await native<NativeMessage>({ action: 'exportInstance', id: profile!.id, path, password, scope })
        void manager.refreshLogs().catch(() => {})
        return result('实例已导出。', { instanceId: profile!.id }, response.path ?? response.message)
      })
    }
    case 'listCodexChats':
      return run({}, async () => {
        const chats = await invoke<CodexChat[]>('assistant_recent_codex_chats', { id: profile!.id })
        return result(`${profile!.name} 有 ${chats.length} 条近期会话。`,
          { instanceId: profile!.id, threadIds: chats.map(({ id }) => id) },
          chats.map(({ title, project }) => project ? `${title} · ${project}` : title).join('\n'))
      })
    case 'openCodexChat': {
      const threadId = text(values, 'threadId', '会话')
      const field = plan.fields.find(({ name }) => name === 'threadId')
      if (!field?.options?.some(({ value }) => value === threadId)) throw new Error('请选择列表中的会话。')
      return run({ threadId }, () => openCodex(profile!, threadId))
    }
    case 'newCodexChat':
      return run({}, () => openCodex(profile!, null))
    case 'exitManager':
      return run({}, async () => {
        await invoke('exit_manager')
        return result('已提交退出请求。')
      })
    default:
      return result('此操作已完成或无需表单。', undefined, undefined, 'error')
  }
}
