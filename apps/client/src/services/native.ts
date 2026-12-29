import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Candidate, Config, EngineError, ExportReceipt, LaunchOutcome, Profile, ProfileDefaults, Request } from '@multi-awe/shared'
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

export function nativeError(reason: unknown): NativeError {
  const error = reason as Partial<EngineError>
  const message = nativeMessage({ message: error?.message ?? String(reason), messageKey: error?.messageKey })
  return new NativeError(message, error?.code, error?.backupAvailable)
}

type DesktopRequest = Exclude<Request, { action: 'exportInstance' }>

async function invokeEngine<T>(request: DesktopRequest, expectedRevision?: number, launchAfter?: boolean): Promise<T> {
  if (!desktop) throw new NativeError(t('workspace.desktopRequired'))
  try {
    return await invoke<T>('engine_request', { request, expectedRevision, launchAfter })
  } catch (reason) {
    throw nativeError(reason)
  }
}

export function native<T>(request: DesktopRequest, expectedRevision?: number) {
  return invokeEngine<T>(request, expectedRevision)
}

export type ProfileSubmission = Extract<Request, { action: 'saveProfile' | 'importInstance' }>
type ProfileResult = {
  config: Config
  profile: Profile
  profileDefaults: ProfileDefaults
  proxyPending?: boolean
  candidates?: Candidate[]
  launch?: LaunchOutcome
}

export function submitProfile(request: ProfileSubmission, launchAfter: boolean, revision?: number) {
  return invokeEngine<ProfileResult>(request, revision, launchAfter)
}

export const chooseDirectory = () => native<string | null>({ action: 'chooseDirectory' })

export async function defaultExportPath(id: string) {
  // The user can still type or browse for a path if Downloads is unavailable.
  return (await native<string | null>({ action: 'defaultExportPath', id }).catch(() => null)) ?? ''
}

export const chooseExportFile = (id?: string) => native<string | null>({ action: 'chooseMigrationFile', save: true, id })

type ExportOptions = Omit<Extract<Request, { action: 'exportInstance' }>, 'action' | 'password'> & { sessionId: string }

export async function exportMigration(options: ExportOptions) {
  try {
    return await invoke<ExportReceipt>('export_migration', options)
  } catch (reason) {
    throw nativeError(reason)
  }
}

export function discardMigrationExport(sessionId: string) {
  return invoke<void>('discard_migration_export', { sessionId })
}
