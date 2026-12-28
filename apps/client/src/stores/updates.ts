import { proxy } from 'valtio/vanilla'
import { bindStore } from './store'

export type UpdatePhase = 'unconfigured' | 'idle' | 'checking' | 'current' | 'available' | 'downloading'
  | 'ready' | 'installing' | 'checkFailed' | 'downloadFailed' | 'installFailed'

export type UpdateStatus = {
  revision: number
  currentVersion: string
  phase: UpdatePhase
  version: string | null
  notes: string | null
  downloaded: number
  total: number | null
  detail: string | null
}

export const { getStore: getUpdateStore, useStore: useUpdateStore } = bindStore(() => {
  const store = proxy({ status: null as UpdateStatus | null })
  return Object.assign(store, {
    receive(status: UpdateStatus | null) {
      if (status && (!store.status || status.revision > store.status.revision)) store.status = status
    },
  })
})

export function hasUpdate(status: UpdateStatus | null) {
  return !!status?.version && ['available', 'ready', 'downloadFailed', 'installFailed'].includes(status.phase)
}
