type NoticeKind = 'success' | 'warning' | 'error' | 'info'
interface NoticeOptions {
  id?: string
  description?: string
  duration?: number
  action?: { label: string; onClick: () => void }
}
export type NoticeEvent = { kind: NoticeKind; message: string; options: NoticeOptions } | { kind: 'dismiss'; id: string }
let listener: ((event: NoticeEvent) => void) | undefined
let pending: NoticeEvent[] = []

function publish(event: NoticeEvent) {
  if (listener) listener(event)
  else pending.push(event)
}

export function listenForNotices(handle: (event: NoticeEvent) => void) {
  listener = handle
  pending.forEach(handle)
  pending = []
  return () => { if (listener === handle) listener = undefined }
}

function notice(kind: NoticeKind) {
  return (message: string, options: NoticeOptions = {}) => publish({ kind, message, options })
}

export const notify = {
  success: notice('success'), warning: notice('warning'), error: notice('error'), info: notice('info'),
  dismiss: (id: string) => publish({ kind: 'dismiss', id }),
}
