import { test as base } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

export const test = base.extend({
  appUrl: [async ({}, use) => {
    if (process.env.UI_TEST_URL) return use(process.env.UI_TEST_URL)
    const server = await preview({
      root: fileURLToPath(new URL('../../', import.meta.url)),
      preview: { host: '127.0.0.1', port: 0 },
    })
    try { await use(server.resolvedUrls.local[0]) } finally { await server.close() }
  }, { scope: 'worker' }],
  openWorkspace: async ({ browser, appUrl }, use) => {
    const errors = []
    const contexts = []
    try {
      await use(async (options = {}) => {
        const context = await browser.newContext({ viewport: options.viewport ?? { width: 1100, height: 760 } })
        contexts.push(context)
        const { initialize, fixture, ...desktopOptions } = options
        if (options.desktop !== false) await context.addInitScript(installDesktop, desktopOptions)
        if (initialize) await context.addInitScript(initialize, fixture)
        const page = await context.newPage()
        page.on('pageerror', error => errors.push(error.message))
        await page.goto(new URL('/#' + (options.path ?? '/instances'), appUrl).href)
        return page
      })
    } finally {
      await Promise.all(contexts.map(context => context.close()))
    }
    if (errors.length) throw new Error(errors.join('\n'))
  },
})

// This is the JS boundary of the desktop window. All writes stay in this
// page's memory; the same production bundle and navigation run in every test.
function installDesktop(options) {
  const proxy = { mode: 'system', url: '' }
  const initialProfiles = [
    ['11111111-1111-4111-8111-111111111111', '测试 A'],
    ['22222222-2222-4222-8222-222222222222', '测试 B'],
  ].map(([id, name]) => ({
    id, name, app: 'chatgpt', note: '', color: '#be185d', source: 'managed',
    root: 'C:/fixture/' + id, proxy, createdAt: '2026-01-01T00:00:00Z',
  }))
  const config = {
    version: 1, revision: 1, profiles: options.profiles ?? initialProfiles,
    settings: {
      defaultRoot: 'C:/fixture', defaultProxy: options.defaultProxy ?? proxy, closeBehavior: 'tray', theme: options.theme ?? 'auto',
      ...(options.locale ? { locale: options.locale } : {}),
    },
  }
  const sources = options.sources ?? []
  const hidden = new Map()
  function inventory() {
    return { sources, installation: { version: '1', path: 'C:/fixture', family: 'test' } }
  }
  function candidates() {
    const history = { app: 'chatgpt', name: '历史 C', root: 'C:/fixture/history' }
    return config.profiles.some(p => p.root === history.root) ? [] : [history]
  }
  function committed(profile, launchAfter) {
    const result = { config, profile, candidates: candidates(), profileDefaults: profileDefaults() }
    result.proxyPending = snapshot().profiles.find(row => row.id === profile.id)?.proxyPending
    if (launchAfter) {
      window.testLaunches.push(profile.id)
      result.launch = options.startError
        ? { status: 'failed', error: { code: 'START_FAILED', message: options.startError } }
        : { status: 'submitted', notice: { message: '操作完成' } }
    }
    return structuredClone(result)
  }
  const labels = { chatgpt: 'ChatGPT', claude: 'Claude', antigravity: 'Antigravity' }
  function profileDefaults() {
    if (options.profileDefaults) return options.profileDefaults
    const suggestions = {}
    const taken = name => config.profiles.some(p => p.name.toLowerCase() === name.toLowerCase())
    for (const [app, label] of Object.entries(labels)) {
      let n = 1 + config.profiles.filter(p => p.app === app).length
      while (taken(label + ' ' + n)) n++
      let origin = label + ' Origin'
      for (let suffix = 2; taken(origin); suffix++) origin = label + ' Origin ' + suffix
      suggestions[app] = { independent: label + ' ' + n, origin }
    }
    return { suggestions, proxy: config.settings.defaultProxy, color: '#be185d' }
  }
  function setVisible(report, visible) {
    report.pending = false
    report.hidden = !visible
    const original = config.profiles.find(p => p.app === report.app && p.source === 'default')
    if (!visible && original) {
      hidden.set(report.app, original)
      config.profiles = config.profiles.filter(p => p !== original)
    } else if (visible && !original && !report.issue) {
      config.profiles.push(hidden.get(report.app) ?? { ...initialProfiles[0], app: report.app,
        name: labels[report.app] + ' Origin', source: 'default', root: '', id: crypto.randomUUID() })
    }
    config.revision++
  }
  function snapshot(overrides = {}) {
    const processes = overrides.processes ?? options.processes ?? []
    const rows = overrides.profiles ?? config.profiles.map(profile => ({
      id: profile.id, state: 'stopped', visible: false, mainPid: null, startedAt: null,
      appliedProxy: null, proxy: null, appearanceOwned: false, appearanceError: null, error: null,
      ...options.runtimes?.find(item => item.id === profile.id),
    }))
    const profiles = rows.map(row => {
      const { source, proxy: configured } = config.profiles.find(p => p.id === row.id) ?? {}
      const applied = row.appliedProxy
      const apps = processes.filter(p => p.profileId === row.id && p.role !== 'helper')
      const sum = key => apps.length && apps.every(p => p[key] != null) ? apps.reduce((n, p) => n + p[key], 0) : null
      const stopped = ['stopped', 'error'].includes(row.state)
      const running = row.state === 'running'
      return {
        errorCode: null,
        metrics: { count: apps.length, cpu: sum('cpu'), memory: sum('memory') },
        capabilities: {
          canStart: stopped, canFocus: running, canRestart: running, canStop: running || row.state === 'unknown',
          canForceStop: !stopped && row.state !== 'starting', canRemove: stopped || source === 'default',
          canUpdateLogin: stopped, canExport: stopped, canApplyAppearance: !!row.appearanceOwned,
        },
        startedExternally: running && source === 'imported' && !row.appearanceOwned,
        proxyPending: applied ? applied.mode !== configured?.mode || (applied.mode === 'manual' && applied.url !== configured?.url)
          : running && source === 'default' && configured.mode !== 'system',
        launchProxyMode: !applied ? null : row.proxy ? 'manual' : source === 'default' && applied.mode === 'system' ? 'system' : 'direct',
        ...row,
      }
    })
    return { configRevision: config.revision, sampledAt: '2026-01-01T12:00:00Z', logicalProcessors: 4,
      ...overrides, processes, profiles }
  }
  let nextCallback = 0
  let maximized = false
  const callbacks = new Map()
  const events = new Map()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      async writeText(text) {
        if (options.copyFails) throw new Error('busy')
        window.testCopied = text
      },
    },
  })
  window.testRequests = []
  window.testLaunches = []
  window.testSubmissions = []
  window.testExports = []
  window.discardedExports = []
  const exportDrafts = new Map()
  const destinations = options.destinations ?? []
  window.testLaunch = destination => {
    destinations.push(destination)
    window.emitDesktopEvent('launch-request')
  }
  window.testCommands = []
  window.isTauri = true
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback(fn) { callbacks.set(++nextCallback, fn); return nextCallback },
    async invoke(command, args) {
      window.testCommands.push(command)
      if (command === 'plugin:event|listen') {
        events.set(args.event, args.handler)
        return args.handler
      }
      if (command === 'plugin:app|version') return '1.5.0'
      if (command === 'enable_window_mica') {
        window.micaTheme = args.theme
        return options.mica ?? false
      }
      if (command === 'set_titlebar_bounds') { window.titlebarBounds = args; return null }
      if (command === 'plugin:window|is_focused') return true
      if (command === 'plugin:window|is_maximized') return maximized
      if (command === 'plugin:window|toggle_maximize') window.testWindowResize(!maximized)
      if (command === 'cli_pending') return window.cliPending ?? null
      if (command === 'cli_answer') { window.cliAnswer = args; window.cliPending = null; return true }
      if (command === 'take_launches') return destinations.splice(0)
      if (command === 'reveal_migration_package') {
        window.revealedPackage = args
        if (options.revealFails) throw new Error('not found')
        return null
      }
      if (command === 'discard_migration_export') {
        window.discardedExports.push(args.sessionId)
        exportDrafts.delete(args.sessionId)
        return null
      }
      if (command === 'export_migration') {
        window.testExports.push(structuredClone(args))
        if (options.generationFailsOnce) {
          options.generationFailsOnce = false
          throw { code: 'ENGINE_ERROR', message: 'no RNG', messageKey: 'migration.generateFailed' }
        }
        if (!exportDrafts.has(args.sessionId)) {
          window.testGeneration = (window.testGeneration ?? 0) + 1
          exportDrafts.set(args.sessionId, 'K7MW-P9RX-4NHT-8YQF-3VDC-6BZE-2JG' + window.testGeneration)
        }
        if (options.exportDelay) await new Promise(resolve => setTimeout(resolve, options.exportDelay))
        if (options.exportErrorOnce) {
          const message = options.exportErrorOnce
          delete options.exportErrorOnce
          throw { code: 'EXPORT_FAILED', message }
        }
        if (options.exportError) throw { code: 'EXPORT_FAILED', message: options.exportError, messageKey: options.exportErrorKey }
        const password = exportDrafts.get(args.sessionId)
        exportDrafts.delete(args.sessionId)
        return { path: args.path, password }
      }
      if (command !== 'engine_request') return null
      const request = args.request
      window.testRequests.push(structuredClone(request))
      if (['saveProfile', 'importInstance'].includes(request.action)) {
        window.testSubmissions.push({ action: request.action, revision: args.expectedRevision, launchAfter: args.launchAfter })
      }
      if (args.expectedRevision != null && args.expectedRevision !== config.revision) {
        throw { code: 'CONFLICT', message: '配置已更改，请重新载入后再操作。' }
      }
      switch (request.action) {
        case 'profileDefaults': return structuredClone(profileDefaults())
        case 'discoverSources':
        case 'bootstrap':
        case 'reviewSources':
        case 'setSourceVisible':
        case 'setInstallationRoot': {
          if (options.holdDiscovery && request.action === 'discoverSources') {
            options.holdDiscovery = false
            await new Promise(resolve => { window.completeDiscovery = resolve })
          }
          const report = sources.find(item => item.app === request.app)
          if (request.action === 'reviewSources') {
            for (const item of sources.filter(item => item.pending)) setVisible(item, request.selected.includes(item.app))
          }
          if (request.action === 'setSourceVisible') setVisible(report, request.visible)
          if (request.action === 'setInstallationRoot') {
            report.root = request.root
            report.issue = null
            setVisible(report, !report.hidden)
          }
          return structuredClone({ config, ...inventory(), logs: [], dataDir: 'C:/fixture', candidates: candidates(),
            profileDefaults: profileDefaults() })
        }
        case 'snapshot': return snapshot()
        case 'logs':
          if (options.holdLogsOnce) {
            options.holdLogsOnce = false
            await new Promise(resolve => { window.releaseLogs = resolve })
          }
          return []
        case 'saveSettings':
          config.settings = request.settings
          config.revision++
          return structuredClone(config)
        case 'resetSettings':
          config.settings = {
            defaultRoot: 'C:/fixture', defaultProxy: proxy, closeBehavior: 'tray', theme: 'auto', locale: 'zh-CN',
          }
          config.revision++
          return structuredClone(config)
        case 'saveProfile': {
          if (options.holdSave) await new Promise(resolve => { window.releaseProfileSave = resolve })
          if (options.saveErrorOnce) {
            const message = options.saveErrorOnce
            delete options.saveErrorOnce
            throw { code: 'SAVE_FAILED', message }
          }
          const profile = { ...request.profile, id: request.id ?? crypto.randomUUID(), createdAt: '2026-01-01' }
          const index = config.profiles.findIndex(item => item.id === profile.id)
          if (index < 0) config.profiles.push(profile)
          else config.profiles[index] = profile
          config.revision++
          return committed(profile, args.launchAfter && !request.id)
        }
        case 'reorderProfiles':
          config.profiles = request.ids.map(id => config.profiles.find(profile => profile.id === id))
          config.revision++
          return structuredClone(config)
        case 'removeProfile': {
          const target = config.profiles.find(profile => profile.id === request.id)
          if (target.source === 'default') {
            setVisible(sources.find(report => report.app === target.app), false)
            return structuredClone({ ...config, hiddenSource: inventory(), candidates: candidates(), profileDefaults: profileDefaults() })
          }
          config.profiles = config.profiles.filter(profile => profile !== target)
          config.revision++
          return structuredClone({ ...config, hiddenSource: null, candidates: candidates(), profileDefaults: profileDefaults() })
        }
        case 'shortcut':
          if (options.shortcutError) throw { code: 'SHORTCUT_FAILED', message: options.shortcutError }
          if (options.shortcutExists && !request.replace) throw { code: 'SHORTCUT_EXISTS', message: '已存在' }
          return { message: '快捷方式已创建' }
        case 'chooseDirectory':
          if (options.chooseDirectoryError) throw { code: 'CHOOSE_FAILED', message: options.chooseDirectoryError }
          return 'C:/fixture/chosen'
        case 'defaultExportPath': {
          if (options.holdExportPath) await new Promise(resolve => { window.releaseExportPath = resolve })
          const profile = config.profiles.find(item => item.id === request.id)
          return profile ? `C:\\Users\\Test\\Downloads\\${profile.name}.mawemig` : null
        }
        case 'chooseMigrationFile': return 'C:/fixture/test.mawemig'
        case 'checkProxy': return { address: request.proxy.url || null, message: '代理可用' }
        case 'importInstance': {
          if (options.importError) throw { code: 'IMPORT_FAILED', message: options.importError }
          const { app = 'chatgpt', name, note, color, root, proxy } = request
          const profile = { ...initialProfiles[0], app, name, note: note ?? '', color: color ?? '#be185d',
            root, proxy, id: crypto.randomUUID() }
          config.profiles.push(profile)
          config.revision++
          return committed(profile, args.launchAfter)
        }
        case 'start':
          if (options.holdStartOnce) {
            options.holdStartOnce = false
            await new Promise(resolve => { window.releaseStart = resolve })
          }
          if (options.startError) throw { code: 'START_FAILED', message: options.startError }
          return { message: '操作完成' }
        case 'focus': case 'stop': case 'forceStop': case 'restart':
        case 'openFolder': return { message: '操作完成' }
        case 'updateInstanceLogin':
          if (options.holdLoginUpdateOnce) {
            options.holdLoginUpdateOnce = false
            await new Promise(resolve => { window.releaseLoginUpdate = resolve })
          }
          if (options.loginUpdateErrorOnce) {
            options.loginUpdateErrorOnce = false
            throw { messageKey: 'migration.loginAccountMismatch' }
          }
          return { messageKey: 'migration.loginUpdated' }
        default: throw new Error('Unhandled test operation: ' + request.action)
      }
    },
  }
  window.emitDesktopEvent = (event, payload) => callbacks.get(events.get(event))?.({ event, id: 1, payload })
  window.testRuntime = updates => window.emitDesktopEvent('runtime-updated', snapshot(updates))
  window.testWindowResize = value => {
    maximized = value
    window.emitDesktopEvent('tauri://resize', { width: innerWidth, height: innerHeight })
  }
}
