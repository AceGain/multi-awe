import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useMatch, useNavigate } from 'react-router'
import { AppShell, useAppShellMobile } from '@astryxdesign/core/AppShell'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Button } from '@astryxdesign/core/Button'
import { invoke } from '@tauri-apps/api/core'
import { PanelLeft } from 'lucide-react'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { navigationActions, shortcutFromEvent } from '@/lib/navigation-shortcuts'
import { getSettingsDialogStore, useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { useDesktopSession } from '@/services/useDesktopSession'
import AppSidebar, { SearchCommands } from '@/app/shell-side-nav/page'
import AppNotifications from '@/components/AppNotifications'
import WindowTitleBar from '@/components/WindowTitleBar'
import { InstanceStatusBadge, instanceStatus } from '@/components/InstanceControls'
import ProfileEditor from '@/components/ProfileEditor'
import { useTranslate } from '@/i18n'

const InstancesView = lazy(() => import('./views/InstancesView'))
const InstanceDetailView = lazy(() => import('./views/InstanceDetailView'))
const AssistantView = lazy(() => import('./views/AssistantView'))
const SettingsDialog = lazy(() => import('./app/settings-dialog/page'))

function SettingsRoute({ assistant = false }: { assistant?: boolean }) {
  const navigate = useNavigate()
  useEffect(() => {
    getSettingsDialogStore().show(assistant ? 'agent' : 'general')
    void navigate('/instances', { replace: true })
  }, [assistant, navigate])
  return null
}

function WorkspaceContent({ collapsed, setCollapsed, version, assistant }: {
  collapsed: boolean; setCollapsed: (value: boolean) => void; version: string; assistant: boolean
}) {
  const t = useTranslate()
  const manager = useManagerStore()
  const match = useMatch('/instances/:id')
  const profile = match && manager.profiles.find(p => p.id === match.params.id)
  const title = assistant ? t('assistant.title') : match ? profile?.name ?? t('instances.detail') : t('instances.title')
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const { isMobile, toggleMobileNav } = useAppShellMobile()
  const toggle = useCallback(() => {
    if (isMobile) toggleMobileNav()
    else setCollapsed(!collapsed)
  }, [isMobile, toggleMobileNav, collapsed, setCollapsed])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.isComposing) return
      if ((!e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if (key === 'b') { e.preventDefault(); toggle() }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [toggle])

  const showInstances = !desktop || !!manager.config
  const loading = <p className="py-20 text-center text-muted-foreground" role="status">{t('workspace.readingConfig')}</p>
  const unavailable = manager.loading ? loading : <Button label={t('workspace.reloadConfig')} onClick={() => void manager.load()} />
  return <div className="@container/workspace workspace-content flex min-h-0 min-w-0 flex-col overflow-hidden">
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
      <IconButton label={t('workspace.toggleSidebar')} tooltip={t('workspace.toggleSidebarShortcut')} size="sm" icon={<PanelLeft size={16} />} onClick={toggle} />
      <span aria-hidden="true" className="h-4 border-l" />
      <h1 className="max-w-48 truncate text-sm font-medium" title={title}>{title}</h1>
      {profile && <InstanceStatusBadge {...instanceStatus(manager, profile.id, t)} />}
      <div ref={setToolbar} id="page-actions" className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2" />
    </header>
    <div id="main-content" className={'min-h-0 flex-1 ' + (assistant ? 'flex overflow-hidden' : 'overflow-y-auto overscroll-contain [scrollbar-gutter:stable]')}>
      <div className={'flex flex-col ' + (assistant ? 'min-w-0 flex-1' : 'gap-3 p-3')}>
        {toolbar && <Suspense fallback={<p role="status">{t('common.loading')}</p>}><Routes>
          <Route path="/instances" element={showInstances ? <InstancesView /> : unavailable} />
          <Route path="/instances/:id" element={showInstances ? <InstanceDetailView /> : unavailable} />
          <Route path="/assistant" element={<AssistantView />} />
          <Route path="/settings" element={<SettingsRoute />} />
          <Route path="/settings/assistant" element={<SettingsRoute assistant />} />
          <Route path="*" element={<Navigate to="/instances" replace />} />
        </Routes></Suspense>}
      </div>
    </div>
    <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t px-4 text-xs text-muted-foreground">
      {!assistant && <span className="truncate">{manager.loading ? t('workspace.readingLocalConfig') :
        t('workspace.instanceSummary', {
          total: manager.profiles.length,
          running: manager.snapshot?.profiles.filter(p => p.state === 'running').length ?? 0,
        })}</span>}
      {version ? <span className="ml-auto tabular-nums">v{version}</span> :
        !desktop && <span className="ml-auto hidden truncate sm:block">{t('workspace.desktopFeatures')}</span>}
    </footer>
  </div>
}

export default function App() {
  const manager = useManagerStore()
  const settings = useSettingsDialogStore()
  const { shortcuts } = usePreferencesStore()
  const assistant = !!useMatch('/assistant')
  const navigate = useNavigate()
  const version = useDesktopSession()
  const [collapsed, setCollapsedState] = useState(() => document.cookie.split('; ').includes('sidebar_state=false'))
  const [drawer, setDrawer] = useState(false)
  const [command, setCommand] = useState(false)
  const [editor, setEditor] = useState<{ id?: string }>()
  const editingProfile = editor?.id ? manager.profiles.find(p => p.id === editor.id) : undefined
  useEffect(() => {
    if (editor?.id && !editingProfile) setEditor(undefined)
  }, [editor, editingProfile])
  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value)
    document.cookie = 'sidebar_state=' + !value + '; path=/; max-age=604800; SameSite=Lax'
  }, [])
  const search = useCallback(() => { setDrawer(false); setCommand(open => !open) }, [])
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || settings.open || editor) return
      const combo = shortcutFromEvent(event)
      if ((combo === 'Control+A' || combo === 'Meta+A') && event.target instanceof HTMLElement &&
        (event.target.matches('input, textarea, select') || event.target.isContentEditable)) return
      const action = navigationActions.find(id => shortcuts[id] === combo)
      if (!action || (command && action !== 'search')) return
      if (!drawer && !command && document.querySelector('dialog:modal')) return
      if (action === 'create' && (!desktop || !manager.config)) return
      event.preventDefault()
      setDrawer(false)
      if (action === 'create') setEditor({})
      else if (action === 'search') search()
      else if (action === 'settings') settings.show()
      else void navigate('/' + action)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcuts, settings, editor, drawer, command, manager, navigate, search])
  const trayProfiles = manager.config && JSON.stringify({
    locale: manager.config.settings.locale,
    profiles: manager.config.profiles.map(p => [p.id, p.name]),
  })
  useEffect(() => {
    if (desktop && trayProfiles) void invoke('set_tray_profiles').catch(manager.report)
  }, [manager, trayProfiles])
  return <>
    <AppShell height="fill" className={desktop ? 'desktop-shell' : undefined} banner={desktop && <WindowTitleBar />} onClick={event => {
      // AppShell focuses main itself. A fragment navigation would replace the desktop route.
      if (event.target instanceof Element && event.target.closest('a[href="#astryx-app-shell-main"]')) event.preventDefault()
    }} mobileNav={{ isOpen: drawer, onOpenChange: setDrawer, hasToggle: false, breakpoint: 'md' }}
      sideNav={<AppSidebar collapsed={!drawer && collapsed} setCollapsed={setCollapsed} closeDrawer={() => setDrawer(false)}
        commandOpen={command} createOpen={!!editor && !editor.id} settingsOpen={settings.open}
        search={search} edit={id => { setDrawer(false); setEditor({ id }) }} />}>
      <WorkspaceContent collapsed={collapsed} setCollapsed={setCollapsed} version={version} assistant={assistant} />
    </AppShell>
    {command && <SearchCommands close={() => setCommand(false)} />}
    {editor && (!editor.id || editingProfile) && <ProfileEditor key={editor.id ?? 'new'} profile={editingProfile}
      close={() => setEditor(undefined)} imported={id => void navigate('/instances/' + encodeURIComponent(id))} />}
    {settings.open && <Suspense fallback={null}><SettingsDialog /></Suspense>}
    <AppNotifications inlineRecovery={assistant || settings.open} />
  </>
}
