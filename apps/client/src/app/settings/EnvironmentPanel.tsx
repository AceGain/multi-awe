import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { RefreshCw } from 'lucide-react'
import { AlertDialog } from '@astryxdesign/core/AlertDialog'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { appLabels, defaultLocale, ProfileAppSchema } from '@multi-awe/shared'
import { SourceOptions } from '@/components/SourceDiscovery'
import { SettingsGroup } from '@/components/SettingsRow'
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
        return <HStack key={app} align="center" justify="between" wrap="wrap" gap={3}>
          <VStack gap={1} className="min-w-0 grow basis-64">
            <HStack align="center" justify="between" wrap="wrap" gap={2}>
              <Text weight="semibold">{appLabels[app]}</Text>
              <Text type="supporting" color="secondary">
                {installation ? (installation.version === 'unknown' ? t('settings.unknownVersion') : installation.version) : t('settings.notDetected')}
                {installation && ' · ' + t(installation.family ? 'sources.package' : 'sources.standalone')}
              </Text>
            </HStack>
            {installation && <Text type="supporting" color="secondary" className="select-text break-all">{installation.path}</Text>}
          </VStack>
          <SourceOptions app={app} />
        </HStack>
      })}
    </SettingsGroup>}
    {desktop && <SettingsGroup title={t('settings.managerData')} target="logs">
      <Text color="secondary" className="select-text break-all">{manager.dataDir}</Text>
      <HStack wrap="wrap" gap={2}>
        <Button size="sm" label={t('settings.openConfig')} onClick={() => manager.openFolder('data')} />
        <Button size="sm" label={t('settings.openLogs')} onClick={() => manager.openFolder('logs')} />
        <Button size="sm" className="ms-auto" variant="ghost" label={t('settings.quit')} onClick={() => invoke('exit_manager')} />
      </HStack>
    </SettingsGroup>}
    <SettingsGroup title={t('settings.reset')} target="reset">
      <HStack align="center" wrap="wrap" gap={3}>
        <Text type="supporting" color="secondary" className="grow basis-72">{t('settings.resetHelp')}</Text>
        <Button size="sm" label={t('settings.reset')} isDisabled={disabled} onClick={() => setConfirm(true)} />
      </HStack>
    </SettingsGroup>
    <AlertDialog isOpen={confirm} onOpenChange={setConfirm} title={t('settings.resetConfirm')}
      description={t('settings.resetHelp')} cancelLabel={t('common.cancel')} actionLabel={t('settings.resetAction')}
      actionVariant="primary" onAction={restore} />
  </>
}
