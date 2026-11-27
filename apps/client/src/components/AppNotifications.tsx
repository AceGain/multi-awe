import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { useToast } from '@astryxdesign/core/Toast'
import { CircleCheck, CircleAlert, Info, TriangleAlert } from 'lucide-react'
import { desktop } from '@/services/native'
import { listenForNotices, notify } from '@/services/notifications'
import { useManagerStore } from '@/stores/manager'

const icons = { success: CircleCheck, warning: TriangleAlert, error: CircleAlert, info: Info }

export default function AppNotifications({ inlineRecovery }: { inlineRecovery: boolean }) {
  const manager = useManagerStore()
  const toast = useToast()
  const active = useRef(new Map<string, () => void>())
  useLayoutEffect(() => listenForNotices(event => {
    if (event.kind === 'dismiss') {
      active.current.get(event.id)?.()
      active.current.delete(event.id)
      return
    }
    const { options, message, kind } = event
    const Icon = icons[kind]
    const { id, description, duration = 4000, action } = options
    const dismiss = toast({
      uniqueID: id, collisionBehavior: 'overwrite', type: kind === 'error' ? 'error' : 'info',
      isAutoHide: Number.isFinite(duration), autoHideDuration: Number.isFinite(duration) ? duration : undefined,
      body: <div className="flex items-start gap-2"><Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div><strong>{message}</strong>{description && <p className="whitespace-pre-wrap break-words">{description}</p>}</div></div>,
      endContent: action && <Button size="sm" label={action.label} onClick={() => { dismiss(); action.onClick() }} />,
      onHide: () => { if (id && active.current.get(id) === dismiss) active.current.delete(id) },
    })
    if (id) active.current.set(id, dismiss)
  }), [toast])

  const { notice, error, errorCode, monitorError } = manager
  const configured = !!manager.config
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  useEffect(() => {
    if (!notice) return
    notify.success(notice, { id: 'manager-notice' })
    manager.notice = ''
  }, [manager, notice])
  useEffect(() => {
    const recovery = !!error && (!configured || errorCode === 'CONFIG_CORRUPT')
    setRecoveryOpen(recovery)
    if (error && !recovery) notify.error('操作未完成', { id: 'manager-error', description: error, duration: 8000 })
    else notify.dismiss('manager-error')
  }, [error, errorCode, configured])
  useEffect(() => {
    if (!monitorError) return
    notify.error('监控暂不可用', { id: 'monitor-error', description: monitorError + '。保留上次采样，相关操作暂不可用。',
      duration: Infinity, action: { label: '重试', onClick: () => void manager.refresh() } })
    return () => notify.dismiss('monitor-error')
  }, [manager, monitorError])
  const timeouts = JSON.stringify((manager.snapshot?.profiles ?? []).filter(p => p.state !== 'stopped' && p.error?.includes('停止超时'))
    .map(p => [p.id, manager.profiles.find(item => item.id === p.id)?.name ?? '实例']))
  useEffect(() => {
    const entries: [string, string][] = JSON.parse(timeouts)
    for (const [id, name] of entries) notify.error(name + ' 停止超时', { id: 'stop-timeout-' + id, duration: Infinity,
      description: '实例仍在后台运行，请强制结束后再重新打开。',
      action: { label: '强制结束', onClick: () => void manager.action(id, 'forceStop') } })
    return () => { for (const [id] of entries) notify.dismiss('stop-timeout-' + id) }
  }, [manager, timeouts])
  useEffect(() => {
    if (!desktop) notify.info('浏览器预览', { id: 'preview', description: '请运行 MultiAWE 桌面应用，使用资料管理、启动和监控功能。', duration: 8000 })
  }, [])
  return <Dialog isOpen={!inlineRecovery && recoveryOpen} purpose="required" role="alertdialog" aria-label="配置读取失败"
    onOpenChange={open => { if (!manager.loading) setRecoveryOpen(open) }}>
    <DialogHeader title="配置读取失败" />
    <p className="whitespace-pre-wrap break-all">{error}</p>
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      <Button label="关闭" isDisabled={manager.loading} onClick={() => setRecoveryOpen(false)} />
      <Button label="重新读取" isDisabled={manager.loading} onClick={() => void manager.load()} />
      {errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable && <Button label="从备份恢复，保留原文件" variant="primary"
        isDisabled={manager.loading} onClick={() => void manager.load('restore')} />}
    </div>
  </Dialog>
}
