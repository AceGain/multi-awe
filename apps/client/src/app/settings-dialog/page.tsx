// Copyright (c) Meta Platforms, Inc. and affiliates.
// Adapted from the Astryx settings-dialog page template for MultiAWE.
import { lazy, Suspense, useId, useLayoutEffect, useRef } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Dialog } from '@astryxdesign/core/Dialog'
import { Divider } from '@astryxdesign/core/Divider'
import { HStack } from '@astryxdesign/core/HStack'
import { useMediaQuery } from '@astryxdesign/core/hooks'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Layout, LayoutContent } from '@astryxdesign/core/Layout'
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { StackItem } from '@astryxdesign/core/Stack'
import { Heading, Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/VStack'
import ManagerSettings from '@/components/ManagerSettings'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore, type SettingsSection } from '@/stores/settings-dialog'
import AppearancePanel from './AppearancePanel'
import ShortcutsPanel from './ShortcutsPanel'
import SessionMaintenancePanel from './SessionMaintenancePanel'
import UpdatePanel from './UpdatePanel'
import { panels, sectionIds } from './panels'
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'
import { useTranslate } from '@/i18n'

const AssistantSettings = lazy(() => import('@/components/assistant/AssistantSettings'))
const dialogHeight = 'min(800px, calc(100dvh - var(--window-titlebar-height, 0px) - 2rem))'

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

export default function SettingsDialog() {
  const t = useTranslate()
  const settings = useSettingsDialogStore()
  const section = settings.section
  const panel = panels[section]
  const titleId = useId()
  const isNarrow = useMediaQuery('(max-width: 640px)')
  const scroller = useRef<HTMLDivElement>(null)
  const search = useSettingsSearch(value => { settings.section = value })
  const narrowSearch = isNarrow && search.isActive
  useLayoutEffect(() => { scroller.current?.scrollTo(0, 0) }, [section])

  function selectPanel(value: SettingsSection) {
    settings.section = value
    search.setQuery('')
  }
  const close = <IconButton label={t('settings.close')} variant="ghost" size="sm" icon={<Icon icon="close" size="sm" />}
    onClick={() => { settings.open = false }} />
  const sectionButtons = sectionIds.map(id => {
    const { label, icon } = panels[id]
    const glyph = <Icon icon={icon} size="sm" color="primary" />
    return isNarrow
      ? <Button key={id} label={t(label)} icon={glyph} variant={id === section ? 'secondary' : 'ghost'}
          size="sm" aria-current={id === section ? 'page' : undefined} onClick={() => selectPanel(id)} />
      : <SideNavItem key={id} label={t(label)} icon={glyph} isSelected={id === section} onClick={() => selectPanel(id)} />
  })

  return <Dialog isOpen={settings.open} onOpenChange={open => { settings.open = open }} purpose="info"
    width={1120} maxHeight={dialogHeight} padding={0} aria-labelledby={titleId} aria-description={t('settings.dialogDescription')}>
    <VStack height={dialogHeight} gap={0}>
      <Layout
        header={isNarrow && <VStack gap={0}>
          <HStack gap={2} align="center" paddingInline={3} paddingBlock={3}>
            <StackItem size="fill"><Text type="label" as="h1" id={titleId}>{t('settings.title')}</Text></StackItem>
            {close}
          </HStack>
          <Divider />
          <VStack paddingInline={3} paddingBlock={2}><SettingsSearchInput search={search} /></VStack>
          {!search.isActive && <>
            <HStack as="nav" aria-label={t('settings.categories')} gap={1} wrap="nowrap" isScrollable paddingInline={3} paddingBlock={2}>
              {sectionButtons}
            </HStack>
            <Divider />
          </>}
        </VStack>}
        start={!isNarrow && <SideNav aria-label={t('settings.categories')} className="shrink-0"
          header={<HStack gap={2} align="center" paddingInline={2} minHeight={32}>
            <Heading level={4} accessibilityLevel={1} id={titleId}>{t('settings.title')}</Heading>
          </HStack>}
          topContent={<SettingsSearchInput search={search} />}>
          {search.isActive ? <SettingsSearchResults search={search} /> :
            <SideNavSection title={t('settings.categories')} isHeaderHidden>{sectionButtons}</SideNavSection>}
        </SideNav>}
        content={<>
          {/* Keep edited values when search covers the panel or the window crosses the breakpoint. */}
          <LayoutContent ref={scroller} isScrollable padding={4} style={narrowSearch ? { display: 'none' } : undefined}>
            {!isNarrow && <HStack width="100%" justify="end" className="sticky top-0 z-1 h-0">
              <HStack className="self-start rounded-md bg-(--color-background-surface)">{close}</HStack>
            </HStack>}
            <VStack as="section" key={section} aria-label={t(panel.label)} gap={4} className="@container/settings">
              <HStack gap={2} align="start">
                <StackItem size="fill"><VStack gap={0.5}>
                  <Heading level={2}>{t(panel.label)}</Heading>
                  <Text type="supporting" color="secondary">{t(panel.description)}</Text>
                </VStack></StackItem>
                {!isNarrow && <VStack aria-hidden="true" width={32} />}
              </HStack>
              {section === 'appearance' && <AppearancePanel />}
              {section === 'shortcuts' && <ShortcutsPanel />}
              {section === 'general' && <><UpdatePanel /><GeneralPanel /></>}
              {section === 'maintenance' && <SessionMaintenancePanel />}
              {section === 'agent' && <Suspense fallback={<p role="status">{t('settings.loadingAssistant')}</p>}><AssistantSettings /></Suspense>}
            </VStack>
          </LayoutContent>
          {narrowSearch && <LayoutContent padding={3} isScrollable><SettingsSearchResults search={search} /></LayoutContent>}
        </>}
      />
    </VStack>
  </Dialog>
}
