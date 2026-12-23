import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Request } from '@multi-awe/shared'
import { isMessageKey, translate as t } from '@/i18n'

export class NativeError extends Error {
  constructor(
    message: string,
    public code = 'NATIVE_ERROR',
    public backupAvailable = false,
  ) {
    super(message)
  }
}

export const desktop = isTauri()

export type NativeMessage = { message: string; messageKey?: string }

export function nativeMessage({ message, messageKey }: NativeMessage): string {
  return isMessageKey(messageKey) ? t(messageKey) : message
}

export async function native<T>(request: Request, expectedRevision?: number): Promise<T> {
  if (!desktop) throw new NativeError(t('workspace.desktopRequired'))
  try {
    return await invoke<T>('engine_request', { request, expectedRevision })
  } catch (reason) {
    const error = reason as Partial<NativeMessage> & { code?: string; backupAvailable?: boolean }
    const message = nativeMessage({ message: error?.message ?? String(reason), messageKey: error?.messageKey })
    throw new NativeError(message, error?.code, error?.backupAvailable)
  }
}

export const chooseDirectory = () => native<string | null>({ action: 'chooseDirectory' })

export async function defaultExportPath(id: string) {
  // The user can still type or browse for a path if Downloads is unavailable.
  return (await native<string | null>({ action: 'defaultExportPath', id }).catch(() => null)) ?? ''
}

export const chooseExportFile = (id?: string) => native<string | null>({ action: 'chooseMigrationFile', save: true, id })
