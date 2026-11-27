import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Sortable from 'sortablejs'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Boxes, FolderInput, GripVertical, Plus, RefreshCw } from 'lucide-react'
import { formatBytes, proxyLabels, type Candidate, type Profile } from '@multi-awe/shared'
import {
  InstanceActionButtons, InstanceStatusBadge, type InstanceActionProps, type instanceStatus,
} from '@/components/InstanceControls'
import mark from '@/assets/chatgpt-mark.png'

type InstanceRow = {
  profile: Profile
  href: string
  metrics: { cpu: number | null; memory: number | null }
  controls: InstanceActionProps['controls']
  status: ReturnType<typeof instanceStatus>
}

export type InstancesPageProps = {
  rows: InstanceRow[]
  candidates: Candidate[]
  loading: boolean
  canRefresh: boolean
  canCreate: boolean
  dragDisabled: boolean
  reordering: boolean
  onReorder: (ids: string[]) => Promise<unknown>
  onRefresh: () => void
  onCreate: (source: 'default' | 'managed') => void
  onEdit: (profile: Profile) => void
  onImport: (candidate: Candidate) => void
  onAction: (id: string, kind: Parameters<InstanceActionProps['onAction']>[0]) => void
}

const sourceLabels: Record<Profile['source'], string> = {
  default: '系统默认实例', imported: '已有资料', managed: '独立资料',
}

type GridProps = Pick<InstancesPageProps, 'rows' | 'dragDisabled' | 'reordering' | 'onAction' | 'onEdit' | 'onReorder'>

function InstanceGrid(props: GridProps) {
  const { rows, dragDisabled, reordering, onAction, onEdit } = props
  const grid = useRef<HTMLDivElement>(null)
  const current = useRef(props)
  useLayoutEffect(() => { current.current = props }, [props])
  useLayoutEffect(() => {
    const list = grid.current
    if (!list) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sortable = Sortable.create(list, {
      dataIdAttr: 'data-profile-id',
      draggable: '[data-profile-id]',
      handle: '[data-drag-handle]:not([aria-disabled="true"])',
      animation: motion.matches ? 0 : 150,
      ghostClass: 'opacity-40', forceFallback: true, fallbackOnBody: true, fallbackTolerance: 4,
      onEnd({ item, oldIndex, newIndex }) {
        if (oldIndex == null || newIndex == null || oldIndex === newIndex) return
        const ids = sortable.toArray()
        // Restore React's last committed DOM order before the store publishes its optimistic order.
        list.removeChild(item)
        list.insertBefore(item, list.children.item(oldIndex))
        if (!current.current.dragDisabled) void current.current.onReorder(ids)
      },
    })
    const updateMotion = () => sortable.option('animation', motion.matches ? 0 : 150)
    motion.addEventListener('change', updateMotion)
    return () => {
      motion.removeEventListener('change', updateMotion)
      sortable.destroy()
    }
  }, [])

  async function moveByKey(id: string, event: KeyboardEvent<HTMLButtonElement>) {
    if (dragDisabled || event.altKey || event.ctrlKey || event.metaKey) return
    const direction = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key]
    if (!direction) return
    event.preventDefault()
    const ids = rows.map(row => row.profile.id)
    const from = ids.indexOf(id)
    const to = from + direction
    if (from < 0 || to < 0 || to >= ids.length) return
    const handle = event.currentTarget
    ids.splice(from, 1)
    ids.splice(to, 0, id)
    await props.onReorder(ids)
    requestAnimationFrame(() => {
      if (handle.isConnected && document.activeElement === document.body) handle.focus()
    })
  }

  return (
    <div ref={grid} role="list" aria-label="实例" aria-busy={reordering || undefined}
      className="grid min-w-0 grid-cols-1 gap-3 @min-[90rem]/workspace:grid-cols-2">
      {rows.map(({ profile, href, metrics, controls, status }) => {
        const description = profile.note || sourceLabels[profile.source]
        const proxy = profile.source === 'default' ? '应用自行管理' : proxyLabels[profile.proxy.mode]
        return (
          <Card key={profile.id} data-profile-id={profile.id} role="listitem" className="min-w-0">
            <div className="flex h-full min-w-0 flex-col gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <a href={href} className="group flex min-w-0 flex-1 items-center gap-3 rounded-sm focus-visible:outline-2">
                  <span className="size-7 shrink-0 bg-current" aria-hidden="true" style={{
                    color: profile.source === 'default' ? undefined : profile.color,
                    mask: `url(${mark}) center / contain no-repeat`,
                  }} />
                  <div className="min-w-0">
                    <div className="truncate font-medium group-hover:underline" title={profile.name}>{profile.name}</div>
                    <div className="truncate text-xs text-muted-foreground" title={description}>{description}</div>
                  </div>
                </a>
                <InstanceStatusBadge {...status} />
                <Button isIconOnly variant="ghost" size="sm" icon={<GripVertical size={16} />}
                  label={`调整 ${profile.name} 的顺序`} tooltip="拖动排序，或按方向键调整顺序"
                  data-drag-handle="" aria-disabled={dragDisabled} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
                  className="touch-none cursor-grab active:cursor-grabbing aria-disabled:cursor-default aria-disabled:opacity-50"
                  onKeyDown={event => { void moveByKey(profile.id, event) }} />
              </div>
              <dl className="grid grid-cols-[0.85fr_1fr_1.25fr] divide-x divide-border rounded-md bg-muted/60 py-2">
                <Metric label="CPU" value={metrics.cpu == null ? '—' : metrics.cpu.toFixed(1) + '%'} />
                <Metric label="内存" value={formatBytes(metrics.memory)} />
                <Metric label="代理" value={proxy} />
              </dl>
              <div className="mt-auto">
                <InstanceActionButtons controls={controls} profileName={profile.name} editable detailsHref={href}
                  onEdit={() => onEdit(profile)} onAction={kind => onAction(profile.id, kind)} />
              </div>
            </div>
          </Card>
        )
      })}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium tabular-nums" title={value}>{value}</dd>
    </div>
  )
}

function ToolbarButton({ label, icon, disabled, onClick }: {
  label: string; icon: ReactNode; disabled?: boolean; onClick: () => void
}) {
  return (
    <Button label={label} size="sm" icon={icon} tooltip={label} isDisabled={disabled}
      className="workspace-action" onClick={onClick}>
      <span className="action-label">{label}</span>
    </Button>
  )
}

export function InstancesPage(props: InstancesPageProps) {
  const { rows, candidates, canRefresh, canCreate, onRefresh, onCreate, onImport } = props
  const [importing, setImporting] = useState(false)
  const descriptionId = useId()
  const toolbar = document.getElementById('page-actions')
  return (
    <section aria-label="实例列表" className="flex min-w-0 flex-col gap-3">
      {toolbar && createPortal(<>
        <ToolbarButton label="刷新" icon={<RefreshCw size={16} />} disabled={!canRefresh} onClick={onRefresh} />
        <ToolbarButton label="新增" icon={<Plus size={16} />} disabled={!canCreate} onClick={() => onCreate('managed')} />
        {candidates.length > 0 && <ToolbarButton label="接入已有资料" icon={<FolderInput size={16} />}
          onClick={() => setImporting(true)} />}
      </>, toolbar)}
      {rows.length ? <InstanceGrid {...props} /> : (
        <Card minHeight={256} className="grid place-content-center">
          <EmptyState title="尚未配置实例" headingLevel={2} icon={<Boxes size={24} />}
            description={props.loading ? '正在读取本地配置…' : '创建独立环境，或接入原版 A 与已有 B。'}
            actions={<>
              <Button variant="primary" label="新建实例" isDisabled={!canCreate} onClick={() => onCreate('managed')} />
              <Button label="接入默认 A" isDisabled={!canCreate} onClick={() => onCreate('default')} />
            </>} />
        </Card>
      )}
      {importing && <Dialog isOpen purpose="form" role="alertdialog" onOpenChange={setImporting} width={480}
        aria-describedby={descriptionId}>
        <DialogHeader title="接入已有资料" />
        <div className="flex flex-col gap-3">
          <p id={descriptionId}>选择要接入的资料，确认配置后保存。已有资料会保留在原目录。</p>
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
            {candidates.map(candidate => (
              <Button key={candidate.root} label={`接入 ${candidate.name}`} tooltip={candidate.root}
                onClick={() => { setImporting(false); onImport(candidate) }} />
            ))}
          </div>
          <div className="flex justify-end"><Button label="取消" data-autofocus="" onClick={() => setImporting(false)} /></div>
        </div>
      </Dialog>}
    </section>
  )
}
