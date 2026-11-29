import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { appLabels, ProfileAppSchema } from '@multi-awe/shared'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'
import { desktop } from '@/services/native'
import { notify } from '@/services/notifications'
import { instanceControlState, instanceStatus } from '@/components/InstanceControls'
import ProfileEditor, { type EditorOptions } from '@/components/ProfileEditor'
import { InstancesPage } from './InstancesPage'

export default function InstancesView() {
  const manager = useManagerStore()
  const settings = useSettingsDialogStore()
  const navigate = useNavigate()
  const [editor, setEditor] = useState<EditorOptions>()
  const noneInstalled = !Object.values(manager.installations).some(Boolean)
  const missing = desktop && !manager.loading && ProfileAppSchema.options
    .filter(app => !manager.installations[app] && (noneInstalled || manager.profiles.some(profile => profile.app === app)))
    .map(app => appLabels[app]).join('、')
  useEffect(() => {
    if (!missing) return
    notify.warning('未检测到 ' + missing + ' 桌面应用', { id: 'installation-missing',
      description: '请在设置的“本机环境”中重新检测。', duration: 8000,
      action: { label: '打开设置', onClick: () => settings.show('general') } })
    return () => notify.dismiss('installation-missing')
  }, [missing, settings])

  const roots = new Set(manager.profiles.map(profile => profile.root.toLowerCase()))
  const rows = manager.profiles.map(profile => ({ profile, href: '#/instances/' + encodeURIComponent(profile.id),
    metrics: manager.metrics(profile.id), controls: instanceControlState(manager, profile.id), status: instanceStatus(manager, profile.id) }))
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
