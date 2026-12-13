import { useState } from 'react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import { Button, type ButtonProps } from '@astryxdesign/core/Button'
import { Crosshair, Info, LoaderCircle, OctagonX, Pencil, Play, RotateCw, Square } from 'lucide-react'
import type { ProfileInput, ProfileRuntime } from '@multi-awe/shared'
import type { useManagerStore } from '@/stores/manager'
import { useTranslate, type Translate } from '@/i18n'

type Manager = ReturnType<typeof useManagerStore>
type State = ProfileRuntime['state']
type ConfirmedAction = 'stop' | 'forceStop' | 'restart'
type Action = 'start' | 'focus' | ConfirmedAction

export function instanceControlState(manager: Manager, id: string) {
  const runtime = manager.runtime(id)
  return {
    state: runtime?.state ?? 'unknown',
    hasRuntime: Boolean(runtime),
    missing: missingInstallation(manager, id),
    canFocus: manager.canFocus(id),
    disabled: Boolean(manager.busy[id] || manager.monitorError || !manager.snapshot),
    editDisabled: Boolean(manager.busy[id] || manager.busy.saveProfile),
  }
}

export function missingInstallation(manager: Manager, id: string) {
  const profile = manager.profiles.find(item => item.id === id)
  return !!profile && !!manager.sources.find(item => item.app === profile.app)?.issue
}

export function instanceStatus(manager: Manager, id: string, t: Translate) {
  const runtime = manager.runtime(id)
  const state = manager.monitorError ? 'unknown' : runtime?.state ?? 'unknown'
  if (missingInstallation(manager, id) && (state === 'stopped' || state === 'error')) {
    return { state: 'error' as const, label: t('sources.unavailable') }
  }
  return { state, label: t(state === 'running' && !runtime?.visible ? 'status.background' : `status.${state}`) }
}

const badgeVariants: Record<State, BadgeVariant> = {
  running: 'success', starting: 'info', stopping: 'warning', stopped: 'neutral', error: 'error', unknown: 'warning',
}

export function InstanceStatusBadge({ state, label, dot = false }: ReturnType<typeof instanceStatus> & { dot?: boolean }) {
  return <Badge variant={badgeVariants[state]} data-runtime-state={state} label={dot ? null : label}
    role={dot ? 'img' : undefined} aria-label={dot ? label : undefined}
    style={dot ? { width: 8, height: 8, padding: 0, borderRadius: '50%' } : undefined} />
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
  stop: { title: 'instances.stop', explanation: 'instances.stopDescription', label: 'instances.confirmStop' },
  forceStop: { title: 'instances.forceStop', explanation: 'instances.forceStopDescription', label: 'instances.confirmForceStop' },
  restart: { title: 'instances.restart', explanation: 'instances.restartDescription', label: 'instances.confirmRestart' },
} as const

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
  const t = useTranslate()
  const [confirm, setConfirm] = useState<ConfirmedAction>()
  const { state, hasRuntime, canFocus, disabled, editDisabled } = controls
  const canStart = state === 'stopped' || state === 'error'
  const canStop = (state === 'running' || state === 'unknown') && hasRuntime
  const transitioning = state === 'starting' || state === 'stopping'
  const label = t(canStart ? 'instances.start' : canStop ? 'instances.stop' : `status.${state}`)
  const LifecycleIcon = transitioning ? LoaderCircle : canStart ? Play : Square
  const explanation = app === 'antigravity' && confirm === 'restart'
    ? t('instances.restartTooltip')
    : confirm && t(confirmations[confirm].explanation)
  return (
    <>
      <div className={`flex items-center gap-2 ${detailsHref ? 'flex-nowrap' : 'flex-wrap'} ${responsive ? 'workspace-actions' : ''}`}>
        <ActionButton label={label} tooltip={responsive ? label : undefined}
          icon={<LifecycleIcon size={16} className={transitioning ? 'animate-spin' : undefined} />}
          variant={canStop || state === 'stopping' ? 'destructive' : 'secondary'}
          isDisabled={disabled || (canStart && controls.missing) || (!canStart && !canStop)} aria-busy={transitioning}
          onClick={() => canStart ? onAction('start') : setConfirm('stop')} />
        {canFocus && <ActionButton label={t('instances.focus')} tooltip={responsive ? t('instances.focus') : undefined}
          icon={<Crosshair size={16} />} isDisabled={disabled} onClick={() => onAction('focus')} />}
        {editable && <ActionButton label={t('instances.edit')} tooltip={responsive ? t('instances.edit') : undefined}
          icon={<Pencil size={16} />} isDisabled={editDisabled} onClick={onEdit} />}
        {detailsHref && <ActionButton label={t('instances.details')} tooltip={responsive ? t('instances.details') : undefined}
          icon={<Info size={16} />} href={detailsHref} />}
        {expanded && !canStart && <>
          <ActionButton label={t('instances.restart')} tooltip={responsive ? t('instances.restart') : undefined}
            icon={<RotateCw size={16} />} isDisabled={disabled || controls.missing || state !== 'running'}
            onClick={() => setConfirm('restart')} />
          <ActionButton label={t('instances.forceStop')} variant="destructive" tooltip={responsive ? t('instances.forceStop') : undefined}
            icon={<OctagonX size={16} />} isDisabled={disabled || state === 'starting'}
            onClick={() => setConfirm('forceStop')} />
        </>}
      </div>
      {confirm && <AlertDialog isOpen title={t('instances.confirmAction', { action: t(confirmations[confirm].title), name: profileName })}
        description={t('instances.interruptionWarning') + t('common.sentenceSeparator') + explanation}
        cancelLabel={t('common.cancel')} actionLabel={t(confirmations[confirm].label)}
        actionVariant={confirm === 'restart' ? 'primary' : 'destructive'}
        onOpenChange={open => { if (!open) setConfirm(undefined) }}
        onAction={() => { setConfirm(undefined); onAction(confirm) }} />}
    </>
  )
}
