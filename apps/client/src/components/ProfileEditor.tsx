import { useMemo, useState } from 'react'
import type { Profile, ProfileInput, Request } from '@multi-awe/shared'
import { chooseDirectory, nativeMessage } from '@/services/native'
import { notify } from '@/services/notifications'
import { useManagerStore } from '@/stores/manager'
import { ProfileEditorForm } from './InstanceForms'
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
  const [existing] = useState(() => profile && { ...profile, proxy: { ...profile.proxy } })
  const [template] = useState(manager.profileDefaults)

  const { defaults, suggestName } = useMemo(() => {
    function suggestName(app: ProfileInput['app'], source: ProfileInput['source']) {
      return template?.suggestions[app][source === 'default' ? 'origin' : 'independent'] ?? ''
    }
    const defaults = existing ?? (template && {
      app, name: initialName ?? suggestName(app, source ?? 'managed'), note: '', color: template.color,
      source: source ?? 'managed', root: initialRoot ?? '', proxy: { ...template.proxy },
    })
    return { defaults, suggestName }
  }, [existing, template, app, source, initialName, initialRoot])
  if (!defaults) return null

  async function save(value: ProfileInput, launch: boolean) {
    const result = await manager.saveProfile({ action: 'saveProfile', profile: value, id: existing?.id ?? null }, launch, revision)
    if (!result) throw new Error(manager.error || t('profile.saveFailed'))
    close()
  }

  async function importProfile(request: Extract<Request, { action: 'importInstance' }>, launch: boolean) {
    // Import appends to the latest config under the engine lock. Only edits and
    // ordinary creates use the version from when this dialog was opened.
    const result = await manager.saveProfile(request, launch)
    if (!result) throw new Error(manager.error || t('migration.importFailed'))
    if (result.launch?.status === 'failed') {
      notify.warning(t('profile.importedStartFailed'), { id: 'manager-error', description: nativeMessage(result.launch.error), duration: 8000 })
    } else {
      notify.success(t('profile.imported'))
    }
    void manager.refresh()
    imported?.(result.profile.id)
    close()
  }
  return <ProfileEditorForm migration={migration} defaults={defaults} editing={!!profile} saving={!!manager.busy.saveProfile}
    lockApp={!!profile || !!initialRoot} suggestName={suggestName}
    defaultRoot={manager.config?.settings.defaultRoot ?? ''} close={close} save={save}
    importProfile={importProfile} browseRoot={chooseDirectory} />
}
