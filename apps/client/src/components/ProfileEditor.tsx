import { useState } from 'react'
import { parseConfig, type Config, type Profile, type ProfileInput, type Request } from '@multi-awe/shared'
import { chooseDirectory, native } from '@/services/native'
import { notify } from '@/services/notifications'
import { useManagerStore } from '@/stores/manager'
import { suggestProfileName } from '@/lib/profile-name'
import ProfileEditorForm from './ProfileEditorForm'
import { useTranslate } from '@/i18n'

export interface EditorOptions {
  migration?: boolean
  profile?: Profile
  app?: ProfileInput['app']
  source?: ProfileInput['source']
  initialRoot?: string
  initialName?: string
}

export default function ProfileEditor({ migration, profile, app = 'chatgpt', source, initialRoot, initialName, close, imported }: EditorOptions & {
  close: () => void
  imported?: (id: string) => void
}) {
  const t = useTranslate()
  const manager = useManagerStore()
  const [revision] = useState(manager.config?.revision)
  // Monitoring can update the profile while this draft is open.
  const [defaults] = useState<ProfileInput>(() => profile ? { ...profile, proxy: { ...profile.proxy } } : {
    app,
    name: initialName ?? suggestProfileName(app, source ?? 'managed', manager.profiles),
    note: '', color: '#be185d', source: source ?? 'managed', root: initialRoot ?? '',
    proxy: { ...(manager.config?.settings.defaultProxy ?? { mode: 'system', url: '' }) },
  })

  async function save(value: ProfileInput, launch: boolean) {
    const result = await manager.saveProfile(value, profile?.id, 'caller', revision)
    if (!result) throw new Error(manager.error || t('profile.saveFailed'))
    if (launch) await manager.action(result.id, 'start')
    close()
  }

  async function importProfile(request: Extract<Request, { action: 'importInstance' }>, launch: boolean) {
    const result = await native<{ config: Config; profile: Profile }>(request)
    manager.config = parseConfig(result.config)
    if (launch && !(await manager.action(result.profile.id, 'start'))) {
      notify.warning(t('profile.importedStartFailed'), { id: 'manager-error', description: manager.error, duration: 8000 })
    } else {
      notify.success(t('profile.imported'))
    }
    void manager.refreshLogs().catch(() => {})
    void manager.refresh()
    imported?.(result.profile.id)
    close()
  }
  return <ProfileEditorForm migration={migration} defaults={defaults} editing={!!profile} saving={!!manager.busy.saveProfile}
    lockApp={!!profile || !!initialRoot} suggestName={(app, source) => suggestProfileName(app, source, manager.profiles)}
    defaultRoot={manager.config?.settings.defaultRoot ?? ''} close={close} save={save}
    importProfile={importProfile} browseRoot={chooseDirectory} />
}
