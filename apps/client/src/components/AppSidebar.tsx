import { Fragment, useMemo, useState } from 'react'
import { useAppShellMobile } from '@astryxdesign/core/AppShell'
import { SideNav, SideNavItem } from '@astryxdesign/core/SideNav'
import { ContextMenu } from '@astryxdesign/core/ContextMenu'
import { CommandPalette } from '@astryxdesign/core/CommandPalette'
import CommandSearchInput from './CommandSearchInput'
import { createCommandSource } from '@/lib/command-search'
import { Badge } from '@astryxdesign/core/Badge'
import { Skeleton } from '@astryxdesign/core/Skeleton'
import { matchPath, useLocation, useMatch, useNavigate } from 'react-router'
import { appLabels, ProfileAppSchema, type ProfileInput } from '@multi-awe/shared'
import { Bot, Boxes, ChevronDown, ChevronRight, Crosshair, FolderOpen, Info, Pencil, Play, Plus, Search, Settings } from 'lucide-react'
import { useManagerStore } from '@/stores/manager'
import { getSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { instanceStatus, InstanceStatusBadge } from './InstanceControls'
import InstanceMark from './InstanceMark'

const links = [
  { id: '/assistant', label: '助手', icon: Bot },
  { id: '/instances', label: '实例', icon: Boxes },
]

export function SearchCommands({ close }: { close: () => void }) {
  const manager = useManagerStore()
  const navigate = useNavigate()
  const source = useMemo(() => createCommandSource([
    ...[...links, { id: '/settings', label: '设置' }].map(item => ({
      id: item.id, label: item.label, auxiliaryData: { group: '导航', keywords: [item.id] } })),
    ...manager.profiles.map(p => ({ id: '/instances/' + encodeURIComponent(p.id), label: p.name,
      auxiliaryData: { group: appLabels[p.app], keywords: [appLabels[p.app], p.note, p.id] } })),
  ], { keywords: item => item.auxiliaryData.keywords }), [manager, manager.config?.profiles, manager.pendingOrder])
  return <CommandPalette isOpen label="搜索实例或命令" aria-description="搜索实例名称、备注或页面，使用方向键选择并按 Enter 打开。" searchSource={source}
    input={<CommandSearchInput placeholder="搜索实例或命令…" label="搜索实例或命令" />}
    emptySearchText="没有匹配的实例或命令" onOpenChange={open => { if (!open) close() }}
    onValueChange={id => {
      close()
      if (id === '/settings') getSettingsDialogStore().show()
      else void navigate(id)
    }} />
}

export default function AppSidebar({ collapsed, setCollapsed, closeDrawer, commandOpen, createOpen, settingsOpen, search, edit }: {
  collapsed: boolean; setCollapsed: (value: boolean) => void; closeDrawer: () => void
  commandOpen: boolean; createOpen: boolean; settingsOpen: boolean
  search: () => void; edit: (id?: string) => void
}) {
  const manager = useManagerStore()
  const { pathname } = useLocation()
  const detail = useMatch('/instances/:id')
  const { isMobile } = useAppShellMobile()
  const navigate = useNavigate()
  const [closedGroups, setClosedGroups] = useState<Partial<Record<ProfileInput['app'], boolean>>>({})
  const settings = <SideNavItem label="设置" aria-haspopup="dialog" aria-expanded={settingsOpen}
    isSelected={settingsOpen} icon={<Settings size={17} />} onClick={() => {
    closeDrawer(); getSettingsDialogStore().show()
  }} />
  const navigation = <SideNav aria-label="工作空间导航"
    collapsible={{ isCollapsed: collapsed, onCollapsedChange: setCollapsed, hasButton: false }}
    footer={settings} topContent={<>
      <SideNavItem label="搜索实例或命令" aria-label="搜索实例或命令" aria-haspopup="dialog" aria-expanded={commandOpen}
        icon={<Search size={17} />} endContent={<kbd>Ctrl K</kbd>} onClick={search} />
      <SideNavItem label="新增实例" aria-haspopup="dialog" aria-expanded={createOpen}
        icon={<Plus size={17} />} isDisabled={!desktop || !manager.config} onClick={() => edit()} />
      {links.map(({ id, label, icon: Icon }) => <SideNavItem key={id} label={label} aria-label={label} href={'#' + id}
        isSelected={!!matchPath(id, pathname)} icon={<Icon size={17} />} onClick={closeDrawer}
        aria-description={id === '/instances' ? manager.profiles.length + ' 个实例' : undefined}
        endContent={id === '/instances' ? <Badge variant="neutral" label={String(manager.profiles.length)} /> : undefined} />)}
    </>}>
    {manager.loading && !manager.config && <div role="status" className="grid gap-2 px-3 py-2">
      <span className="sr-only">正在读取实例…</span>
      <Skeleton width="80%" height={16} /><Skeleton width="65%" height={16} />
    </div>}
    {ProfileAppSchema.options.map(app => {
      const profiles = manager.profiles.filter(profile => profile.app === app)
      if (!profiles.length) return null
      const groupOpen = !closedGroups[app]
      return <Fragment key={app}>
        {!collapsed && <SideNavItem label={appLabels[app]} aria-expanded={groupOpen}
          onClick={() => setClosedGroups(groups => ({ ...groups, [app]: groupOpen }))}
          endContent={groupOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />} />}
        {(collapsed || groupOpen) && profiles.map(profile => {
          const { id } = profile
          const status = instanceStatus(manager, id)
          const path = '/instances/' + encodeURIComponent(id)
          const focus = manager.canFocus(id)
          const canStart = ['stopped', 'error'].includes(manager.runtime(id)?.state ?? '')
          return <ContextMenu key={id} label={profile.name + '操作'} items={[
            { label: focus ? '定位窗口' : '启动实例', icon: focus ? <Crosshair size={16} /> : <Play size={16} />,
              isDisabled: (!focus && !canStart) || !!manager.busy[id] || !!manager.monitorError,
              onClick: () => void manager.action(id, focus ? 'focus' : 'start') },
            { label: '查看详情', icon: <Info size={16} />, onClick: () => { closeDrawer(); void navigate(path) } },
            { type: 'divider' },
            { label: '编辑配置', icon: <Pencil size={16} />, isDisabled: !!(manager.busy[id] || manager.busy.saveProfile), onClick: () => edit(id) },
            { label: '打开资料目录', icon: <FolderOpen size={16} />, isDisabled: !!manager.busy.folder, onClick: () => void manager.openFolder('profile', id) },
          ]}>
            <SideNavItem label={profile.name} aria-label={profile.name} aria-description={status.label} href={'#' + path} onClick={closeDrawer}
              isSelected={detail?.params.id === id} icon={<InstanceMark profile={profile} className="size-4" />}
              endContent={<InstanceStatusBadge {...status} />} />
          </ContextMenu>
        })}
      </Fragment>
    })}
  </SideNav>
  if (isMobile) return navigation
  return <div className="relative h-full">
    {navigation}
    <button type="button" tabIndex={-1} aria-label="切换侧栏宽度" title="展开或折叠侧栏"
      className="sidebar-rail" onClick={() => setCollapsed(!collapsed)} />
  </div>
}
