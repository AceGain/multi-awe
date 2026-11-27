import { useState } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import { Button, type ButtonProps } from '@astryxdesign/core/Button'
import { Crosshair, Info, LoaderCircle, OctagonX, Pencil, Play, RotateCw, Square } from 'lucide-react'
import { stateLabels, type ProfileInput, type ProfileRuntime } from '@multi-awe/shared'
import type { useManagerStore } from '@/stores/manager'

type Manager = ReturnType<typeof useManagerStore>
type State = ProfileRuntime['state']
type ConfirmedAction = 'stop' | 'forceStop' | 'restart'
type Action = 'start' | 'focus' | ConfirmedAction

export function instanceControlState(manager: Manager, id: string) {
  const runtime = manager.runtime(id)
  return {
    state: runtime?.state ?? 'unknown',
    hasRuntime: Boolean(runtime),
    canFocus: manager.canFocus(id),
    disabled: Boolean(manager.busy[id] || manager.monitorError || !manager.snapshot),
    editDisabled: Boolean(manager.busy[id] || manager.busy.saveProfile),
  }
}

export function instanceStatus(manager: Manager, id: string) {
  const runtime = manager.runtime(id)
  const state = manager.monitorError ? 'unknown' : runtime?.state ?? 'unknown'
  return { state, label: state === 'running' && !runtime?.visible ? '后台运行' : stateLabels[state] }
}

const badgeVariants: Record<State, BadgeVariant> = {
  running: 'success', starting: 'info', stopping: 'warning', stopped: 'neutral', error: 'error', unknown: 'warning',
}

export function InstanceStatusBadge({ state, label }: ReturnType<typeof instanceStatus>) {
  return <Badge variant={badgeVariants[state]} label={label} data-runtime-state={state} />
}

export type InstanceActionProps = {
  profileName: string
  app: ProfileInput['app']
  controls: ReturnType<typeof instanceControlState>
  expanded?: boolean
  responsive?: boolean
  editable?: boolean
  detailsHref?: string
  onEdit?: () => void
  onAction: (kind: Action) => void
}

const confirmations = {
  stop: { title: '停止', explanation: '先请求正常关闭窗口，仍在后台运行时会结束属于该实例的应用进程。', label: '确认停止' },
  forceStop: { title: '强制结束', explanation: '将强制结束已确认属于该实例的应用进程。', label: '确认结束' },
  restart: { title: '重启', explanation: '先请求关闭实例，确认退出后再启动。', label: '确认重启' },
}

function ActionButton(props: ButtonProps) {
  return (
    <Button size="sm" {...props}>
      <span className="action-label">{props.label}</span>
    </Button>
  )
}

export function InstanceActionButtons({
  profileName, app, controls, expanded, responsive, editable, detailsHref, onEdit, onAction,
}: InstanceActionProps) {
  const [confirm, setConfirm] = useState<ConfirmedAction>()
  const { state, hasRuntime, canFocus, disabled, editDisabled } = controls
  const canStart = state === 'stopped' || state === 'error'
  const canStop = (state === 'running' || state === 'unknown') && hasRuntime
  const transitioning = state === 'starting' || state === 'stopping'
  const label = canStart ? '启动' : canStop ? '停止' : stateLabels[state]
  const LifecycleIcon = transitioning ? LoaderCircle : canStart ? Play : Square
  const explanation = app === 'antigravity' && confirm === 'restart'
    ? '先尝试关闭窗口，必要时结束实例进程，确认退出后再启动。'
    : confirm && confirmations[confirm].explanation
  return (
    <>
      <div className={`flex items-center gap-2 ${detailsHref ? 'flex-nowrap' : 'flex-wrap'} ${responsive ? 'workspace-actions' : ''}`}>
        <ActionButton label={label} tooltip={responsive ? label : undefined}
          icon={<LifecycleIcon size={16} className={transitioning ? 'animate-spin' : undefined} />}
          variant={canStop || state === 'stopping' ? 'destructive' : 'secondary'}
          isDisabled={disabled || (!canStart && !canStop)} aria-busy={transitioning}
          onClick={() => canStart ? onAction('start') : setConfirm('stop')} />
        {canFocus && <ActionButton label="定位" tooltip={responsive ? '定位' : undefined}
          icon={<Crosshair size={16} />} isDisabled={disabled} onClick={() => onAction('focus')} />}
        {editable && <ActionButton label="编辑" tooltip={responsive ? '编辑' : undefined}
          icon={<Pencil size={16} />} isDisabled={editDisabled} onClick={onEdit} />}
        {detailsHref && <ActionButton label="详情" tooltip={responsive ? '详情' : undefined}
          icon={<Info size={16} />} href={detailsHref} />}
        {expanded && !canStart && <>
          <ActionButton label="重启" tooltip={responsive ? '重启' : undefined}
            icon={<RotateCw size={16} />} isDisabled={disabled || state !== 'running'}
            onClick={() => setConfirm('restart')} />
          <ActionButton label="强制结束" variant="destructive" tooltip={responsive ? '强制结束' : undefined}
            icon={<OctagonX size={16} />} isDisabled={disabled || state === 'starting'}
            onClick={() => setConfirm('forceStop')} />
        </>}
      </div>
      {confirm && <AlertDialog isOpen title={`${confirmations[confirm].title} ${profileName}？`}
        description={'此操作可能中断实例中正在进行的任务。' + explanation}
        cancelLabel="取消" actionLabel={confirmations[confirm].label}
        actionVariant={confirm === 'restart' ? 'primary' : 'destructive'}
        onOpenChange={open => { if (!open) setConfirm(undefined) }}
        onAction={() => { setConfirm(undefined); onAction(confirm) }} />}
    </>
  )
}
