import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event'
import type { Snapshot } from '@multi-awe/shared'
import { getManagerStore } from '@/stores/manager'
import { getUpdateStore, type UpdateStatus } from '@/stores/updates'
import { desktop, nativeError, nativeMessage, type NativeMessage } from './native'
import { notify } from './notifications'
import { translate as t } from '@/i18n'

type Destination = { kind: 'missing' } | { kind: 'open'; id: string; action: 'start' | 'focus' | null }

export function useDesktopSession() {
  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  useEffect(() => { navigateRef.current = navigate }, [navigate])
  const [version, setVersion] = useState('')
  useEffect(() => {
    const manager = getManagerStore()
    let disposed = false
    let ready = false
    let opening = Promise.resolve()
    const listeners: UnlistenFn[] = []
    async function register<T>(name: string, callback: EventCallback<T>) {
      const stop = await listen<T>(name, event => { if (!disposed) callback(event) })
      if (disposed) stop()
      else listeners.push(stop)
    }
    function visibility() {
      if (desktop) void invoke('set_monitor_visible', { visible: document.visibilityState !== 'hidden' }).catch(manager.report)
    }
    async function launchPending() {
      if (disposed) return
      const destinations = await invoke<Destination[]>('take_launches')
      for (const destination of destinations) {
        if (disposed) return
        if (destination.kind === 'missing') {
          manager.report(new Error(t('workspace.missingShortcutInstance')))
          continue
        }
        await navigateRef.current('/instances/' + encodeURIComponent(destination.id))
        // Only navigation is ordered. The store already guards in-flight actions by instance.
        if (destination.action) void manager.action(destination.id, destination.action)
      }
    }
    function openDestinations() {
      if (!ready || disposed) return
      opening = opening.then(launchPending).catch(reason => manager.report(nativeError(reason)))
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
          register('launch-request', openDestinations),
          register('tray-error', e => manager.report(nativeError(e.payload))),
          register<boolean>('manager-visible', ({ payload: restored }) => {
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
        openDestinations()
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
