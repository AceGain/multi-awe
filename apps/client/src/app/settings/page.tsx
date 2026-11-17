// Copyright (c) Meta Platforms, Inc. and affiliates.
// Adapted from the Astryx settings-dialog page template for MultiAWE.
import { lazy, Suspense, useLayoutEffect } from 'react'
import { matchPath, useLocation } from 'react-router'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { HStack } from '@astryxdesign/core/HStack'
import { Icon } from '@astryxdesign/core/Icon'
import { Heading, Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/VStack'
import ManagerSettings from '@/components/ManagerSettings'
import { settingsPaths, useOpenSettings, type SettingsSection } from '@/lib/settings-navigation'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import AppearancePanel from './AppearancePanel'
import ShortcutsPanel from './ShortcutsPanel'
import SessionMaintenancePanel from './SessionMaintenancePanel'
import UpdatePanel from './UpdatePanel'
import { panels, sectionIds } from './panels'
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'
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
  if (manager.config) return <ManagerSettings key={manager.config.revision} settings={manager.config.settings} />
  return manager.loading && <p role="status">{t('workspace.readingConfig')}</p>
}

export default function SettingsPage() {
  const t = useTranslate()
  const { pathname } = useLocation()
  const section = sectionIds.find(id => matchPath(settingsPaths[id], pathname)) ?? 'appearance'
  const panel = panels[section]
  const openSettings = useOpenSettings()
  const search = useSettingsSearch(selectPanel)
  useLayoutEffect(() => { document.getElementById('main-content')?.scrollTo(0, 0) }, [section])

  function selectPanel(value: SettingsSection) {
    if (value !== section) openSettings(value)
  }

  return <section aria-label={t('settings.title')}
    className="grid min-w-0 gap-4 @min-[42rem]/workspace:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]">
    <div className="flex min-w-0 flex-col gap-2 border-b pb-3 @min-[42rem]/workspace:border-r @min-[42rem]/workspace:border-b-0 @min-[42rem]/workspace:pr-4">
      <SettingsSearchInput search={search} />
      {search.isActive ? <SettingsSearchResults search={search} /> :
        <nav aria-label={t('settings.categories')}
          className="flex min-w-0 gap-1 overflow-x-auto pb-1 @min-[42rem]/workspace:flex-col @min-[42rem]/workspace:overflow-visible">
          {sectionIds.map(id => <Button key={id} label={t(panels[id].label)} icon={<Icon icon={panels[id].icon} size="sm" />}
            size="sm" variant={id === section ? 'secondary' : 'ghost'} aria-current={id === section ? 'page' : undefined}
            className="shrink-0 justify-start" onClick={() => { search.setQuery(''); selectPanel(id) }} />)}
        </nav>}
    </div>
    {/* Keep edited values while compact search results cover the current panel. */}
    <div className={search.isActive ? 'hidden min-w-0 @min-[42rem]/workspace:block' : 'min-w-0'}>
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
    </div>
  </section>
}
