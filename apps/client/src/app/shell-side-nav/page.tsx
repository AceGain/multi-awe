import { Activity, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { CommandPalette } from '@astryxdesign/core/CommandPalette'
import { ContextMenu } from '@astryxdesign/core/ContextMenu'
import { Divider } from '@astryxdesign/core/Divider'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { useAppShellMobile } from '@astryxdesign/core/AppShell'
import { MoreMenu } from '@astryxdesign/core/MoreMenu'
import { useResizable } from '@astryxdesign/core/Resizable'
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { Skeleton } from '@astryxdesign/core/Skeleton'
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack'
import { matchPath, useLocation, useMatch, useNavigate } from 'react-router'
import { appLabels, ProfileAppSchema, type Profile } from '@multi-awe/shared'
import { ArrowLeft, Bot, Boxes, Crosshair, FolderOpen, Info, PanelLeft, Pencil, Play, Plus, Search, Settings } from 'lucide-react'
import SettingsNavigation, { SettingsFooter } from '@/app/settings/SettingsNavigation'
import { settingsSectionForPath } from '@/app/settings/panels'
import CommandSearchInput from '@/components/CommandSearchInput'
import InstanceMark, { AppMark } from '@/components/InstanceMark'
import { InstanceStatusBadge, instanceStatus, missingInstallation } from '@/components/InstanceControls'
import { useTranslate } from '@/i18n'
import { createCommandSource } from '@/lib/command-search'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { navigationLabels, shortcutLabel, type NavigationAction } from '@/lib/navigation-shortcuts'
import { settingsPaths, useLeaveSettings, useOpenSettings } from '@/lib/settings-navigation'

const links = [
  { id: '/assistant', label: 'assistant.title', icon: Bot },
  { id: '/instances', label: 'instances.title', icon: Boxes },
] as const

export function SearchCommands({ close }: { close: () => void }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const navigate = useNavigate()
  const openSettings = useOpenSettings()
  const source = useMemo(() => createCommandSource([
    ...[...links, { id: settingsPaths.general, label: 'settings.title' } as const].map(item => ({
      id: item.id, label: t(item.label), auxiliaryData: { group: t('sidebar.navigation'), keywords: [item.id] } })),
    ...manager.profiles.map(p => ({ id: '/instances/' + encodeURIComponent(p.id), label: p.name,
      auxiliaryData: { group: appLabels[p.app], keywords: [appLabels[p.app], p.note, p.id] } })),
  ], { keywords: item => item.auxiliaryData.keywords }), [manager, manager.config?.profiles, manager.pendingOrder, t])
  return <CommandPalette isOpen label={t('sidebar.search')} aria-description={t('sidebar.searchHelp')} searchSource={source}
    input={<CommandSearchInput placeholder={t('sidebar.searchPlaceholder')} label={t('sidebar.search')} />}
    emptySearchText={t('sidebar.noResults')} onOpenChange={open => { if (!open) close() }}
    onValueChange={id => {
      close()
      if (id === settingsPaths.general) openSettings()
      else void navigate(id)
    }} />
}

type SidebarProps = {
  collapsed: boolean
  setCollapsed: (value: boolean) => void
  closeDrawer: () => void
  commandOpen: boolean
  createOpen: boolean
  search: () => void
  edit: (id?: string) => void
}

function InstanceNavItem({ profile, manager, selected, closeDrawer, edit, isMoreMenuOpen, onMoreMenuChange, onContextMenuOpen }: {
  profile: Profile; manager: ReturnType<typeof useManagerStore>; selected: boolean
  isMoreMenuOpen: boolean
  onMoreMenuChange: (id: string, open: boolean) => void
  onContextMenuOpen: () => void
} & Pick<SidebarProps, 'closeDrawer' | 'edit'>) {
  const t = useTranslate()
  const navigate = useNavigate()
  const [keyboardMenu, setKeyboardMenu] = useState(false)
  const openedWithPointer = useRef(false)
  const { id, name } = profile
  const moreMenuTriggerRef = useCallback((trigger: HTMLSpanElement | null) => {
    if (trigger) return () => onMoreMenuChange(id, false)
  }, [id, onMoreMenuChange])
  const status = instanceStatus(manager, id, t)
  const path = '/instances/' + encodeURIComponent(id)
  const focus = manager.canFocus(id)
  const canStart = !missingInstallation(manager, id) && ['stopped', 'error'].includes(manager.runtime(id)?.state ?? '')
  const menuLabel = t('sidebar.actions', { name })
  const items = [
    { label: focus ? t('sidebar.focusWindow') : t('sidebar.startInstance'), icon: focus ? <Crosshair size={16} /> : <Play size={16} />,
      isDisabled: (!focus && !canStart) || !!manager.busy[id] || !!manager.monitorError,
      onClick: () => void manager.action(id, focus ? 'focus' : 'start') },
    { label: t('sidebar.details'), icon: <Info size={16} />, onClick: () => { closeDrawer(); void navigate(path) } },
    { type: 'divider' as const },
    { label: t('sidebar.edit'), icon: <Pencil size={16} />, isDisabled: !!(manager.busy[id] || manager.busy.saveProfile), onClick: () => edit(id) },
    { label: t('sidebar.openData'), icon: <FolderOpen size={16} />, isDisabled: !!manager.busy.folder, onClick: () => void manager.openFolder('profile', id) },
  ]
  return <ContextMenu label={menuLabel} items={items} onOpenChange={open => { if (open) onContextMenuOpen() }}>
    <div className="instance-nav-row" data-keyboard-menu={keyboardMenu || undefined}
      onPointerLeave={() => setKeyboardMenu(false)} onPointerDown={() => setKeyboardMenu(false)}>
      <SideNavItem label={name} aria-label={name} aria-description={status.label} href={'#' + path}
        isSelected={selected} onClick={closeDrawer} icon={<InstanceMark profile={profile} className="size-4" />}
        actions={<span className="relative inline-grid place-items-center" onClick={event => event.stopPropagation()}>
          {status.state !== 'stopped' && <span className="instance-nav-status absolute inline-flex pointer-events-none">
            <InstanceStatusBadge {...status} dot />
          </span>}
          <span className="instance-nav-menu" ref={moreMenuTriggerRef} onFocus={event => {
            if (!event.currentTarget.contains(event.target)) return
            setKeyboardMenu(!openedWithPointer.current && event.target.matches(':focus-visible'))
            openedWithPointer.current = false
          }}
            onBlur={() => setKeyboardMenu(false)}>
            <MoreMenu size="sm" label={menuLabel} items={items} isMenuOpen={isMoreMenuOpen} onOpenChange={open => {
              if (open) openedWithPointer.current = !keyboardMenu
              onMoreMenuChange(id, open)
            }} />
          </span>
        </span>} />
    </div>
  </ContextMenu>
}

export default function AppSidebar({ collapsed, setCollapsed, closeDrawer, commandOpen, createOpen, search, edit }: SidebarProps) {
  const t = useTranslate()
  const manager = useManagerStore()
  const { pathname } = useLocation()
  const detail = useMatch('/instances/:id')
  const settings = useMatch('/settings/*')
  const { isMobile } = useAppShellMobile()
  const defaultWidth = settings ? 224 : 256
  const previousWidth = useRef(defaultWidth)
  const sidebar = useResizable({
    defaultSize: defaultWidth, minSize: 220, maxSize: 420,
    collapsible: true, isCollapsed: collapsed, onCollapseChange: setCollapsed,
  })
  useLayoutEffect(() => {
    // Keep an explicitly resized sidebar shared across both views.
    if (collapsed || defaultWidth === previousWidth.current) return
    if (sidebar.size === previousWidth.current) sidebar.resize(defaultWidth)
    previousWidth.current = defaultWidth
  }, [collapsed, defaultWidth, sidebar])

  const { resize } = sidebar
  useLayoutEffect(() => {
    if (collapsed || isMobile) return
    const handle = document.querySelector<HTMLElement>('.astryx-app-shell-sidenav .astryx-resize-handle')
    if (!handle) return
    function highlight(event: PointerEvent) {
      const el = event.currentTarget as HTMLElement
      const { top, height } = el.getBoundingClientRect()
      el.style.setProperty('--resize-position', Math.max(0, Math.min(height, event.clientY - top)) + 'px')
    }
    function reset(event: MouseEvent) {
      // Double-click restores this view's width instead of collapsing the sidebar.
      event.stopPropagation()
      resize(defaultWidth)
    }
    const controller = new AbortController()
    const options = { signal: controller.signal, capture: true }
    handle.addEventListener('pointermove', highlight, options)
    handle.addEventListener('pointerenter', highlight, options)
    handle.addEventListener('pointerdown', highlight, options)
    handle.addEventListener('dblclick', reset, options)
    return () => controller.abort()
  }, [collapsed, isMobile, defaultWidth, resize])
  const openSettings = useOpenSettings()
  const leaveSettings = useLeaveSettings()
  const { shortcuts } = usePreferencesStore()
  const [hoveredAction, setHoveredAction] = useState<NavigationAction>()
  const [openMoreMenuId, setOpenMoreMenuId] = useState<string>()

  const changeMoreMenu = useCallback((id: string, open: boolean) => {
    if (open) setOpenMoreMenuId(id)
    else setOpenMoreMenuId(current => current === id ? undefined : current)
  }, [])

  function shortcutProps(action: NavigationAction, idleContent?: ReactNode) {
    const label = t(navigationLabels[action])
    const keys = shortcutLabel(shortcuts[action])
    return {
      className: 'group/nav-action',
      label: collapsed && hoveredAction === action ? label + ' (' + keys + ')' : label,
      onMouseEnter: collapsed ? () => setHoveredAction(action) : undefined,
      onMouseLeave: collapsed ? () => setHoveredAction(undefined) : undefined,
      'aria-label': label,
      'aria-keyshortcuts': shortcuts[action],
      endContent: <>
        {idleContent && <span className="group-hover/nav-action:hidden">{idleContent}</span>}
        <kbd aria-hidden="true" className="hidden whitespace-nowrap text-xs text-muted-foreground group-hover/nav-action:inline">{keys}</kbd>
      </>,
    }
  }
  const back = <SideNavItem label={t('settings.back')} icon={<Icon icon={ArrowLeft} size="sm" />} onClick={() => {
    closeDrawer()
    leaveSettings()
  }} />
  const toggle = <IconButton label={t('workspace.toggleSidebar')} tooltip={t('workspace.toggleSidebarShortcut')}
    variant="ghost" size="sm" icon={<Icon icon={PanelLeft} size="sm" />} onClick={() => setCollapsed(!collapsed)} />
  return <SideNav aria-label={t(settings ? 'settings.categories' : 'sidebar.workspaceNavigation')}
    collapsible={{ isCollapsed: collapsed, onCollapsedChange: setCollapsed, hasButton: false }}
    resizable={isMobile ? false : sidebar}
    header={settings && (collapsed ? <VStack align="center" gap={1}>{toggle}{back}</VStack> :
      <HStack align="center" gap={1}><StackItem size="fill">{back}</StackItem>{!isMobile && toggle}</HStack>)}
    footer={settings ? <SettingsFooter section={settingsSectionForPath(pathname)} closeDrawer={closeDrawer} /> : <SideNavSection title={t('settings.title')} isHeaderHidden>
      <SideNavItem {...shortcutProps('settings')} href={'#' + settingsPaths.general}
        icon={<Icon icon={Settings} size="sm" />} onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          closeDrawer()
          openSettings()
        }} />
    </SideNavSection>}>
    {settings && <SettingsNavigation key={pathname} section={settingsSectionForPath(pathname)} collapsed={collapsed} closeDrawer={closeDrawer} />}
    <Activity mode={settings ? 'hidden' : 'visible'}>
      <SideNavSection title={t('sidebar.navigation')} isHeaderHidden>
        <SideNavItem {...shortcutProps('create')} aria-haspopup="dialog" aria-expanded={createOpen}
          icon={<Icon icon={Plus} size="sm" />} isDisabled={!desktop || !manager.config} onClick={() => edit()} />
        <SideNavItem {...shortcutProps('search')} aria-haspopup="dialog" aria-expanded={commandOpen}
          icon={<Icon icon={Search} size="sm" />} onClick={search} />
        {links.map(({ id, icon }) => <SideNavItem key={id} href={'#' + id}
          {...shortcutProps(id === '/instances' ? 'instances' : 'assistant',
            id === '/instances' && <Badge variant="neutral" label={String(manager.profiles.length)} />)}
          isSelected={!!matchPath(id, pathname)} icon={<Icon icon={icon} size="sm" />} onClick={closeDrawer}
          aria-description={id === '/instances' ? t('sidebar.instanceCount', { count: manager.profiles.length }) : undefined} />)}
      </SideNavSection>
      {(manager.loading || manager.profiles.length > 0) && <Divider />}
      {manager.loading && !manager.config && <div role="status" className="grid gap-2 px-3 py-2">
        <span className="sr-only">{t('sidebar.readingInstances')}</span>
        <Skeleton width="80%" height={16} /><Skeleton width="65%" height={16} />
      </div>}
      {manager.profiles.length > 0 && <SideNavSection title={t('instances.title')} isHeaderHidden>
        {ProfileAppSchema.options.map(app => {
          const profiles = manager.profiles.filter(profile => profile.app === app)
          if (!profiles.length) return null
          return <SideNavItem key={app} label={appLabels[app]} aria-label={appLabels[app]} icon={collapsed && <AppMark app={app} />} collapsible>
            <VStack gap={0.5} className="instance-nav-items">
              {profiles.map(profile => <InstanceNavItem key={profile.id} profile={profile} manager={manager}
                selected={detail?.params.id === profile.id} closeDrawer={closeDrawer} edit={edit}
                isMoreMenuOpen={openMoreMenuId === profile.id} onMoreMenuChange={changeMoreMenu}
                onContextMenuOpen={() => setOpenMoreMenuId(undefined)} />)}
            </VStack>
          </SideNavItem>
        })}
      </SideNavSection>}
    </Activity>
  </SideNav>
}
