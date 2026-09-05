import { createElement, useSyncExternalStore, type ComponentType, type ReactPortal } from 'react'
import { createPortal } from 'react-dom'
import { defineComponent, h, onBeforeUnmount, onMounted, onUpdated, shallowRef } from 'vue'

// The remaining Vue routes provide the mount points. Portals keep every migrated
// control in one React tree, including its theme, locale and dialog providers.
const views = new Map<HTMLElement, ReactPortal>()
const listeners = new Set<() => void>()
let snapshot: ReactPortal[] = []
let nextViewId = 0

function publish() {
  snapshot = [...views.values()]
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function MigratedViews() {
  return useSyncExternalStore(subscribe, () => snapshot)
}

export function reactView<P extends object>(View: ComponentType<P>, tag: 'div' | 'span' = 'div') {
  return defineComponent({
    name: View.displayName ?? View.name,
    inheritAttrs: false,
    setup(_, { attrs }) {
      const host = shallowRef<HTMLElement>()
      const key = String(++nextViewId)
      function update() {
        if (!host.value) return
        views.set(host.value, createPortal(createElement(View, { ...attrs } as P), host.value, key))
        publish()
      }
      onMounted(update)
      onUpdated(update)
      onBeforeUnmount(() => {
        if (host.value && views.delete(host.value)) publish()
      })
      return () => h(tag, { ref: host, style: { display: 'contents' } })
    },
  })
}
