// Copyright (c) Meta Platforms, Inc. and affiliates.
// Adapted from the Astryx settings-dialog page template for MultiAWE.
import { lazy, Suspense, useLayoutEffect } from 'react'
import { useLocation } from 'react-router'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { HStack } from '@astryxdesign/core/HStack'
import { Heading, Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/VStack'
import ManagerSettings from '@/components/ManagerSettings'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import AppearancePanel from './AppearancePanel'
import ShortcutsPanel from './ShortcutsPanel'
import SessionMaintenancePanel from './SessionMaintenancePanel'
import UpdatePanel from './UpdatePanel'
import { panels, settingsSectionForPath } from './panels'
import { useTranslate } from '@/i18n'

const AssistantSettings = lazy(() => import('@/components/assistant/AssistantSettings'))

function GeneralPanel() {
  const t = useTranslate()
  const manager = useManagerStore()
  if (!desktop) return <p>{t('settings.desktopRequired')}</p>
  if (manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT')) {
    return <Banner collapsible={false} status="error" title={t('settings.configFailed')} description={manager.error}>
      <HStack gap={2} wrap="wrap">
        <Button size="sm" label={t('settings.reload')} isDisabled={manager.loading} onClick={() => manager.load()} />
        {manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable &&
          <Button size="sm" label={t('settings.restore')} isDisabled={manager.loading} onClick={() => manager.load('restore')} />}
      </HStack>
    </Banner>
  }
  if (manager.config) return <ManagerSettings key={JSON.stringify(manager.config.settings)} settings={manager.config.settings} />
  return manager.loading && <p role="status">{t('workspace.readingConfig')}</p>
}

export default function SettingsPage() {
  const t = useTranslate()
  const { pathname } = useLocation()
  const section = settingsSectionForPath(pathname)
  const panel = panels[section]
  useLayoutEffect(() => { document.getElementById('main-content')?.scrollTo(0, 0) }, [section])

  return <VStack as="section" aria-label={t('settings.title')}>
    <VStack as="section" key={section} aria-label={t(panel.label)} gap={4} className="@container/settings">
      <VStack gap={0.5}>
        <Heading level={2}>{t(panel.label)}</Heading>
        <Text type="supporting" color="secondary">{t(panel.description)}</Text>
      </VStack>
      {section === 'appearance' && <AppearancePanel />}
      {section === 'shortcuts' && <ShortcutsPanel />}
      {section === 'general' && <><UpdatePanel /><GeneralPanel /></>}
      {section === 'maintenance' && <SessionMaintenancePanel />}
      {section === 'agent' && <Suspense fallback={<p role="status">{t('settings.loadingAssistant')}</p>}><AssistantSettings /></Suspense>}
    </VStack>
  </VStack>
}
