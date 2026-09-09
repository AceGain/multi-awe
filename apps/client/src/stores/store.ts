import { useSyncExternalStore } from 'react'
import { getVersion, subscribe } from 'valtio/vanilla'

/** The desktop window and its imperative services share one store for its entire lifetime. */
export function bindStore<T extends object>(create: () => T) {
  let instance: T | undefined
  function getStore(): T {
    return instance ??= create()
  }
  const listen = (notify: () => void) => subscribe(getStore(), notify)
  const version = () => getVersion(getStore())!

  function useStore(): T {
    useSyncExternalStore(listen, version, version)
    return getStore()
  }

  return { getStore, useStore }
}
