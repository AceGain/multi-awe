import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useMatch, useNavigate } from 'react-router'
import { AppShell, useAppShellMobile } from '@astryxdesign/core/AppShell'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Button } from '@astryxdesign/core/Button'
import { invoke } from '@tauri-apps/api/core'
import { PanelLeft } from 'lucide-react'
import { useManagerStore } from '@/stores/manager'
import { getSettingsDialogStore, useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { useDesktopSession } from '@/services/useDesktopSession'
import AppSidebar, { SearchCommands } from '@/components/AppSidebar'
import AppNotifications from '@/components/AppNotifications'
import { InstanceStatusBadge, instanceStatus } from '@/components/InstanceControls'
import ProfileEditor from '@/components/ProfileEditor'

const InstancesView = lazy(() => import('./views/InstancesView'))
const InstanceDetailView = lazy(() => import('./views/InstanceDetailView'))
const AssistantView = lazy(() => import('./views/AssistantView'))
const SettingsDialog = lazy(() => import('./components/SettingsDialog'))

function SettingsRoute({ assistant = false }: { assistant?: boolean }) {
  const navigate = useNavigate()
  useEffect(() => {
    getSettingsDialogStore().show(assistant ? 'agent' : 'general')
    void navigate(assistant ? '/assistant' : '/instances', { replace: true })
  }, [assistant, navigate])
  return null
}

function WorkspaceContent({ collapsed, setCollapsed, search, version, assistant }: {
  collapsed: boolean; setCollapsed: (value: boolean) => void; search: () => void; version: string; assistant: boolean
}) {
  const manager = useManagerStore()
  const settings = useSettingsDialogStore()
  const match = useMatch('/instances/:id')
  const profile = match && manager.profiles.find(p => p.id === match.params.id)
  const title = assistant ? '助手' : match ? profile?.name ?? '实例详情' : '实例'
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const { isMobile, toggleMobileNav } = useAppShellMobile()
  const toggle = useCallback(() => {
    if (isMobile) toggleMobileNav()
    else setCollapsed(!collapsed)
  }, [isMobile, toggleMobileNav, collapsed, setCollapsed])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if (key === 'b') { e.preventDefault(); toggle() }
      if (key === 'k' && !settings.open) { e.preventDefault(); search() }
      if (key === 'a' && !(e.target instanceof HTMLElement && (e.target.matches('input, textarea') || e.target.isContentEditable))) e.preventDefault()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [toggle, search, settings])

  const showInstances = !desktop || !!manager.config
  const loading = <p className="py-20 text-center text-muted-foreground" role="status">正在读取本机配置与安装信息…</p>
  const unavailable = manager.loading ? loading : <Button label="重新读取配置" onClick={() => void manager.load()} />
  return <div className="@container/workspace flex h-svh min-h-0 min-w-0 flex-col overflow-hidden">
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
      <IconButton label="展开或折叠侧栏" tooltip="展开或折叠侧栏（Ctrl+B）" size="sm" icon={<PanelLeft size={16} />} onClick={toggle} />
      <span aria-hidden="true" className="h-4 border-l" />
      <h1 className="max-w-48 truncate text-sm font-medium" title={title}>{title}</h1>
      {profile && <InstanceStatusBadge {...instanceStatus(manager, profile.id)} />}
      <div ref={setToolbar} id="page-actions" className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2" />
    </header>
    <div id="main-content" className={'min-h-0 flex-1 ' + (assistant ? 'flex overflow-hidden' : 'overflow-y-auto overscroll-contain [scrollbar-gutter:stable]')}>
      <div className={'flex flex-col ' + (assistant ? 'min-w-0 flex-1' : 'gap-3 p-3')}>
        {toolbar && <Suspense fallback={<p role="status">正在加载…</p>}><Routes>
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
      {!assistant && <span className="truncate">{manager.loading ? '正在读取本机配置…' :
        manager.profiles.length + ' 个实例 · ' + (manager.snapshot?.profiles.filter(p => p.state === 'running').length ?? 0) + ' 个运行中'}</span>}
      {version ? <span className="ml-auto tabular-nums">v{version}</span> :
        !desktop && <span className="ml-auto hidden truncate sm:block">在桌面应用中使用本机管理功能</span>}
    </footer>
  </div>
}

export default function App() {
  const manager = useManagerStore()
  const settings = useSettingsDialogStore()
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
  const trayProfiles = manager.config && JSON.stringify(manager.config.profiles.map(p => [p.id, p.name]))
  useEffect(() => {
    if (desktop && trayProfiles) void invoke('set_tray_profiles').catch(manager.report)
  }, [manager, trayProfiles])
  return <>
    <AppShell height="fill" onClick={event => {
      // AppShell focuses main itself. A fragment navigation would replace the desktop route.
      if (event.target instanceof Element && event.target.closest('a[href="#astryx-app-shell-main"]')) event.preventDefault()
    }} mobileNav={{ isOpen: drawer, onOpenChange: setDrawer, hasToggle: false, breakpoint: 'md' }}
      sideNav={<AppSidebar collapsed={!drawer && collapsed} setCollapsed={setCollapsed} closeDrawer={() => setDrawer(false)}
        commandOpen={command} createOpen={!!editor && !editor.id} settingsOpen={settings.open}
        search={search} edit={id => { setDrawer(false); setEditor({ id }) }} />}>
      <WorkspaceContent collapsed={collapsed} setCollapsed={setCollapsed} search={search} version={version} assistant={assistant} />
    </AppShell>
    {command && <SearchCommands close={() => setCommand(false)} />}
    {editor && (!editor.id || editingProfile) && <ProfileEditor key={editor.id ?? 'new'} profile={editingProfile}
      close={() => setEditor(undefined)} imported={id => void navigate('/instances/' + encodeURIComponent(id))} />}
    {settings.open && <Suspense fallback={null}><SettingsDialog /></Suspense>}
    <AppNotifications inlineRecovery={assistant || settings.open} />
  </>
}
