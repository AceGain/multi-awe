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

export default function InstanceDetailView() {
  const { id } = useParams()
  return <Detail key={id} id={id!} />
}

function Detail({ id }: { id: string }) {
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
    notify.error(appearanceError ? '窗口外观异常' : '实例需要处理', { id: toastId,
      description: [error, appearanceError].filter(Boolean).join('；'), duration: Infinity,
      action: appearanceError && appearanceOwned ? { label: '重新应用外观', onClick: () => void manager.action(id, 'applyAppearance') } : undefined })
    return () => notify.dismiss(toastId)
  }, [manager, id, error, appearanceError, appearanceOwned])
  useEffect(() => {
    if (!external) return
    const toastId = 'external-instance-' + id
    notify.info('外部启动的实例', { id: toastId, description: '任务栏图标使用此实例的颜色。通过 MultiAWE 启动时，窗口标题也会显示实例名称。', duration: 8000 })
    return () => notify.dismiss(toastId)
  }, [id, external])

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
    catch (reason) { notify.error('无法启用采样', { description: String(reason) }) }
  }
  const toolbar = document.getElementById('page-actions')
  return <>
    {profile && toolbar && createPortal(<InstanceActionButtons expanded responsive profileName={profile.name} app={profile.app}
      controls={instanceControlState(manager, id)} onAction={action => void manager.action(id, action)} />, toolbar)}
    <InstanceDetailPage profile={profile} runtime={runtime} sampledAt={manager.snapshot?.sampledAt} metrics={manager.metrics(id)}
      sampling={manager.snapshot?.ioSampling} processes={manager.snapshot?.processes.filter(proc => proc.profileId === id) ?? []}
      logs={manager.logs.filter(log => log.profileId === id).slice(0, 15)}
      canRemove={!!profile && !manager.busy[id] && !manager.monitorError && ['stopped', 'error'].includes(runtime?.state ?? '')}
      openEditor={() => setEditing(true)} createShortcut={createShortcut} retrySampling={retrySampling}
      openFolder={profileId => void manager.openFolder('profile', profileId)}
      remove={async profileId => { if (await manager.remove(profileId)) await navigate('/instances') }}
      onExported={scope => {
        notify.success(scope === 'instance' ? '实例已加密导出' : '登录状态已加密导出', { description: '请单独保管迁移密码。恢复时，在添加实例中选择“导入实例”。' })
        void manager.refreshLogs().catch(() => {})
      }} />
    {editing && profile && <ProfileEditor profile={profile} close={() => setEditing(false)} />}
  </>
}
