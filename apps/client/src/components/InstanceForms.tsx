import { lazy, Suspense, type ComponentType } from 'react'

// Suspend only the requested form so the workspace and CLI listeners stay mounted.
function lazyForm<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  const Form = lazy(load)
  return function LazyForm(props: P) {
    return <Suspense fallback={null}><Form {...props} /></Suspense>
  }
}

export const ProfileEditorForm = lazyForm(() => import('./ProfileEditorForm'))
export const InstanceExportDialog = lazyForm(() => import('./InstanceExportDialog'))
export const InstanceLoginUpdateDialog = lazyForm(() => import('./InstanceLoginUpdateDialog'))
