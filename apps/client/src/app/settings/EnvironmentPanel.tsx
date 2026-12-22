import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, FileText, Folder, Power, RefreshCw, RotateCcw } from 'lucide-react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Button } from '@astryxdesign/core/Button'
import { HStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { appLabels, defaultLocale, ProfileAppSchema } from '@multi-awe/shared'
import { SourceOptions } from '@/components/SourceDiscovery'
import { AppMark } from '@/components/InstanceMark'
import { SettingsDisclosure, SettingsGroup, SettingsItem } from '@/components/SettingsRow'
import { useTranslate } from '@/i18n'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { defaultNavigationShortcuts } from '@/lib/navigation-shortcuts'
import { desktop } from '@/services/native'

export default function EnvironmentPanel() {
  const t = useTranslate()
  const manager = useManagerStore()
  const preferences = usePreferencesStore()
  const [confirm, setConfirm] = useState(false)
  const disabled = !!manager.busy.settings || (desktop && (!manager.config || manager.loading))
  function restore() {
    setConfirm(false)
    if (desktop) void manager.resetSettings()
    else {
      preferences.setTheme('auto')
      preferences.setLocale(defaultLocale)
      preferences.setShortcuts(defaultNavigationShortcuts)
    }
  }

  return <>
    {desktop && <SettingsGroup title={t('settings.detection')} target="environment" action={
      <Button size="sm" label={t('settings.redetect')} icon={<RefreshCw size={14} />} isDisabled={manager.loading} onClick={() => manager.load()} />}>
      {ProfileAppSchema.options.map(app => {
        const installation = manager.installations[app]
        const report = manager.sources.find(item => item.app === app)
        const connected = manager.profiles.some(profile => profile.app === app && profile.source === 'default')
        const version = installation?.version === 'unknown' ? t('settings.unknownVersion') : installation?.version
        const item = {
          icon: <AppMark app={app} branded />,
          label: appLabels[app],
          description: installation ? [version, t(installation.family ? 'sources.package' : 'sources.standalone')].filter(Boolean).join(' · ')
            : t('settings.notDetected'),
        }
        if (!installation && !report) return <SettingsItem key={app} {...item} />
        return <SettingsDisclosure key={app} {...item} defaultOpen={!!report?.issue && report.issue !== 'missing'}
          status={report && !report.issue && <HStack align="center" gap={1} className="shrink-0">
            {connected && <Check size={14} aria-hidden="true" className="text-success" />}
            <Text type="supporting" color="secondary">{t(connected ? 'settings.connected' : report.hidden ? 'sources.hidden' : 'settings.notConnected')}</Text>
          </HStack>}>
          {installation && <Text type="supporting" color="secondary" className="select-text break-all">{installation.path}</Text>}
          <SourceOptions app={app} />
        </SettingsDisclosure>
      })}
    </SettingsGroup>}
    {desktop && <SettingsGroup title={t('settings.managerData')}>
      <SettingsItem icon={<Folder size={18} />} label={t('settings.configFolder')} target="config"
        description={<Text type="supporting" color="secondary" className="select-text break-all">{manager.dataDir}</Text>}
        end={<Button size="sm" label={t('settings.open')} aria-label={t('settings.openConfig')} onClick={() => manager.openFolder('data')} />} />
      <SettingsItem icon={<FileText size={18} />} label={t('settings.logs')} description={t('settings.logsHint')} target="logs"
        end={<Button size="sm" label={t('settings.open')} aria-label={t('settings.openLogs')} onClick={() => manager.openFolder('logs')} />} />
    </SettingsGroup>}
    <SettingsGroup title={t('settings.managerActions')}>
      <SettingsItem icon={<RotateCcw size={18} />} label={t('settings.reset')} description={t('settings.resetHint')} target="reset"
        end={<Button size="sm" label={t('settings.resetAction')} aria-label={t('settings.reset')} isDisabled={disabled} onClick={() => setConfirm(true)} />} />
      {desktop && <SettingsItem icon={<Power size={18} />} label={t('settings.quit')} description={t('settings.onExitHelp')} target="quit"
        end={<Button size="sm" label={t('settings.exit')} aria-label={t('settings.quit')} onClick={() => invoke('exit_manager')} />} />}
    </SettingsGroup>
    <AlertDialog isOpen={confirm} onOpenChange={setConfirm} title={t('settings.resetConfirm')}
      description={t('settings.resetHelp')} cancelLabel={t('common.cancel')} actionLabel={t('settings.resetAction')}
      actionVariant="primary" onAction={restore} />
  </>
}
