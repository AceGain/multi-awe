import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { appLabels, ProfileAppSchema } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { useOpenSettings } from '@/lib/settings-navigation'
import { usePreferencesStore } from '@/stores/preferences'
import { desktop } from '@/services/native'
import { notify } from '@/services/notifications'
import { instanceControlState, instanceStatus } from '@/components/InstanceControls'
import ProfileEditor, { type EditorOptions } from '@/components/ProfileEditor'
import { InstancesPage } from './InstancesPage'
import { useTranslate } from '@/i18n'

export default function InstancesView() {
  const t = useTranslate()
  const { locale } = usePreferencesStore()
  const manager = useManagerStore()
  const openSettings = useOpenSettings()
  const navigate = useNavigate()
  const [editor, setEditor] = useState<EditorOptions>()
  const noneInstalled = !Object.values(manager.installations).some(Boolean)
  const missing = desktop && !manager.loading ? new Intl.ListFormat(locale).format(ProfileAppSchema.options
    .filter(app => !manager.installations[app] && ((noneInstalled && !manager.sources.some(item => item.app === app && item.hidden)) || manager.profiles.some(profile => profile.app === app)))
    .map(app => appLabels[app])) : ''
  useEffect(() => {
    if (!missing) return
    notify.warning(t('instances.appNotFound', { app: missing }), { id: 'installation-missing',
      description: t('instances.findAppHelp'), duration: 8000,
      action: { label: t('instances.openSettings'), onClick: () => openSettings('instances', 'environment') } })
    return () => notify.dismiss('installation-missing')
  }, [missing, openSettings, t])

  const roots = new Set(manager.profiles.map(profile => profile.root.toLowerCase()))
  const rows = manager.profiles.map(profile => ({ profile, href: '#/instances/' + encodeURIComponent(profile.id),
    metrics: manager.metrics(profile.id), controls: instanceControlState(manager, profile.id), status: instanceStatus(manager, profile.id, t) }))
  return <>
    <InstancesPage rows={rows} candidates={manager.candidates.filter(item => !roots.has(item.root.toLowerCase()))}
      loading={manager.loading} canRefresh={desktop && !manager.loading} canCreate={desktop && !!manager.config}
      dragDisabled={!desktop || manager.loading || !!manager.busy.reorderProfiles || rows.length < 2}
      reordering={!!manager.busy.reorderProfiles} onReorder={manager.reorderProfiles}
      onRefresh={() => void manager.load()} onCreate={source => setEditor({ source })}
      onEdit={profile => setEditor({ profile })} onImport={item => setEditor({ app: item.app, source: 'imported', initialRoot: item.root, initialName: item.name })}
      onAction={(id, action) => void manager.action(id, action)} />
    {editor && <ProfileEditor {...editor} close={() => setEditor(undefined)} imported={id => void navigate('/instances/' + encodeURIComponent(id))} />}
  </>
}
