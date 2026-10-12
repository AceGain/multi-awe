import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Request } from '@multi-awe/shared'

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

export async function native<T>(request: Request): Promise<T> {
  if (!desktop) throw new NativeError('请在 MultiAWE 桌面应用中使用本机管理功能。')
  try {
    return await invoke<T>('engine_request', { request })
  } catch (reason) {
    const error = reason as { message?: string; code?: string; backupAvailable?: boolean }
    throw new NativeError(error?.message ?? String(reason), error?.code, error?.backupAvailable)
  }
}

export const chooseDirectory = () => native<string | null>({ action: 'chooseDirectory' })
