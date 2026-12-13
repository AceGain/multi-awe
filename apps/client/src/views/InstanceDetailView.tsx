import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useParams } from 'react-router'
import type { Snapshot } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { native, NativeError } from '@/services/native'
import { notify } from '@/services/notifications'
import { InstanceActionButtons, instanceControlState } from '@/components/InstanceControls'
import ProfileEditor from '@/components/ProfileEditor'
import InstanceDetailPage, { type DetailProps } from './InstanceDetailPage'
import { useTranslate } from '@/i18n'

export default function InstanceDetailView() {
  const { id } = useParams()
  return <Detail key={id} id={id!} />
}

function Detail({ id }: { id: string }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const navigate = useNavigate()
  const profile = manager.profiles.find(item => item.id === id)
  const runtime = profile && manager.runtime(profile.id)
  const [editing, setEditing] = useState(false)
  const { error, appearanceError, appearanceOwned } = runtime ?? {}
  const external = runtime?.state === 'running' && profile?.source === 'imported' && !appearanceOwned
  useEffect(() => {
    if (!error && !appearanceError) return
    const toastId = 'instance-error-' + id
    notify.error(appearanceError ? t('instances.appearanceError') : t('instances.needsAttention'), { id: toastId,
      description: [error, appearanceError].filter(Boolean).join('\n'), duration: Infinity,
      action: appearanceError && appearanceOwned ? { label: t('instances.reapplyAppearance'), onClick: () => void manager.action(id, 'applyAppearance') } : undefined })
    return () => notify.dismiss(toastId)
  }, [manager, id, error, appearanceError, appearanceOwned, t])
  useEffect(() => {
    if (!external) return
    const toastId = 'external-instance-' + id
    notify.info(t('instances.startedExternally'), { id: toastId, description: t('instances.startedExternallyHelp'), duration: 8000 })
    return () => notify.dismiss(toastId)
  }, [id, external, t])

  const createShortcut: DetailProps['createShortcut'] = async (profileId, name, replace) => {
    try {
      const result = await native<{ message: string }>({ action: 'shortcut', id: profileId, name, replace })
      manager.notice = result.message
      await manager.refreshLogs().catch(manager.report)
      return { kind: 'created' }
    } catch (reason) {
      const exists = reason instanceof NativeError && reason.code === 'SHORTCUT_EXISTS'
      const message = reason instanceof Error ? reason.message : String(reason)
      return { kind: exists ? 'exists' : 'error', message }
    }
  }
  async function retrySampling() {
    const action = manager.snapshot?.ioSampling.state === 'permissionRequired' ? 'enableIoSampling' : 'retryIoSampling'
    try { await manager.acceptSnapshot(await native<Snapshot>({ action })) }
    catch (reason) { notify.error(t('instances.samplingFailed'), { description: String(reason) }) }
  }
  const controls = instanceControlState(manager, id)
  const toolbar = document.getElementById('page-actions')
  const canChangeStoppedInstance = !!profile && !manager.busy[id] && !manager.monitorError && ['stopped', 'error'].includes(runtime?.state ?? '')
  return <>
    {profile && toolbar && createPortal(<InstanceActionButtons expanded responsive profileName={profile.name} app={profile.app}
      controls={controls} onAction={action => void manager.action(id, action)} />, toolbar)}
    <InstanceDetailPage profile={profile} runtime={runtime} sampledAt={manager.snapshot?.sampledAt} metrics={manager.metrics(id)}
      sampling={manager.snapshot?.ioSampling} processes={manager.snapshot?.processes.filter(proc => proc.profileId === id) ?? []}
      logs={manager.logs.filter(log => log.profileId === id).slice(0, 15)}
      missing={controls.missing}
      canRemove={profile?.source === 'default' ? !manager.busy.sources : canChangeStoppedInstance}
      canUpdateLogin={canChangeStoppedInstance && !controls.missing}
      openEditor={() => setEditing(true)} createShortcut={createShortcut} retrySampling={retrySampling}
      openFolder={profileId => void manager.openFolder('profile', profileId)}
      remove={async profileId => { if (await manager.remove(profileId)) await navigate('/instances') }}
      onLoginUpdated={() => {
        notify.success(t('migration.loginUpdated'), { description: t('migration.loginUpdatedHelp') })
        void manager.refreshLogs().catch(manager.report)
      }}
      onExported={(scope, message) => {
        notify.success(scope === 'login' ? t('instances.loginExportComplete') : t('instances.exportComplete'), { description: message || t('instances.exportCompleteHelp') })
        void manager.refreshLogs().catch(() => {})
      }} />
    {editing && profile && <ProfileEditor profile={profile} close={() => setEditing(false)} />}
  </>
}
