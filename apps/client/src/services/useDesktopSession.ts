import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event'
import type { Snapshot } from '@multi-awe/shared'
import { getManagerStore } from '@/stores/manager'
import { getUpdateStore, type UpdateStatus } from '@/stores/updates'
import { desktop, nativeMessage, type NativeMessage } from './native'
import { notify } from './notifications'
import { translate as t } from '@/i18n'

export function useDesktopSession() {
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  useEffect(() => { navigateRef.current = navigate }, [navigate])
  const [version, setVersion] = useState('')
  useEffect(() => {
    const manager = getManagerStore()
    let disposed = false
    let hiddenToTray = false
    let ready = false
    const queued: string[][] = []
    const listeners: UnlistenFn[] = []
    async function register<T>(name: string, callback: EventCallback<T>) {
      const stop = await listen<T>(name, event => { if (!disposed) callback(event) })
      if (disposed) stop()
      else listeners.push(stop)
    }
    function visibility() {
      if (desktop) void invoke('set_monitor_visible', { visible: !hiddenToTray && document.visibilityState !== 'hidden' }).catch(manager.report)
    }
    async function launch(args: string[]) {
      const index = args.indexOf('--profile')
      if (disposed || index < 0) return
      if (!ready) { queued.push(args); return }
      const id = args[index + 1]
      if (!manager.profiles.some(p => p.id === id)) {
        manager.report(new Error(t('workspace.missingShortcutInstance')))
        return
      }
      await navigateRef.current('/instances/' + encodeURIComponent(id))
      if (!args.includes('--details')) await manager.action(id, args.includes('--focus') && manager.canFocus(id) ? 'focus' : 'start')
    }
    async function start() {
      if (desktop) {
        void getVersion().then(value => { if (!disposed) setVersion(value) }).catch(error => console.warn(t('workspace.versionFailed'), error))
        await Promise.all([
          register<NativeMessage & { code?: string }>('runtime-error', e => {
            if (e.payload.code === 'MAINTENANCE_SCHEDULER') {
              notify.error(t('maintenance.schedulerError'), { id: 'maintenance-scheduler', description: nativeMessage(e.payload) })
            } else manager.monitorError = nativeMessage(e.payload)
          }),
          register<Snapshot>('runtime-updated', e => void manager.acceptSnapshot(e.payload)),
          register<string[]>('launch-request', e => void launch(e.payload).catch(manager.report)),
          register('hidden-to-tray', () => { hiddenToTray = true; visibility() }),
          register('manager-visible', () => {
            const restored = hiddenToTray
            hiddenToTray = false
            visibility()
            if (restored && ready && !manager.loading) void manager.load()
            else void manager.refresh()
          }),
          register<UpdateStatus>('desktop-update', e => getUpdateStore().receive(e.payload)),
        ])
        void invoke<UpdateStatus>('update_status').then(status => {
          if (!disposed) getUpdateStore().receive(status)
        }).catch(error => console.warn(error))
      }
      if (disposed) return
      await manager.load()
      if (disposed) return
      ready = true
      if (desktop) {
        visibility()
        await launch(await invoke<string[]>('startup_arguments'))
        for (const args of queued) await launch(args)
      }
    }
    document.addEventListener('visibilitychange', visibility)
    void start().catch(manager.report)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', visibility)
      listeners.forEach(stop => stop())
    }
  }, [])
  return version
}
