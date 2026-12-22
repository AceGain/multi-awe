// Copyright (c) Meta Platforms, Inc. and affiliates.
// Adapted from the Astryx settings-dialog page template for MultiAWE.
import { lazy, Suspense, useLayoutEffect, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Heading, Text } from '@astryxdesign/core/Text'
import ManagerSettings from '@/components/ManagerSettings'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import AppearancePanel from './AppearancePanel'
import ShortcutsPanel from './ShortcutsPanel'
import SessionMaintenancePanel from './SessionMaintenancePanel'
import EnvironmentPanel from './EnvironmentPanel'
import SettingsDrafts from './SettingsDrafts'
import UpdatePanel from './UpdatePanel'
import { panels, settingsSectionForPath } from './panels'
import { useTranslate } from '@/i18n'

const AssistantSettings = lazy(() => import('@/components/assistant/AssistantSettings'))

// A result can target an asynchronously loaded form or a closed disclosure.
function useSettingsFocus() {
  const { key, pathname, state, search } = useLocation()
  const focus = state?.settingsFocus ?? (pathname === '/settings/shortcuts' ? 'shortcuts' :
    new URLSearchParams(search).get('focus') === 'provider' ? 'provider' : undefined)
  useLayoutEffect(() => {
    const main = document.getElementById('main-content')
    if (!main) return
    if (!focus) { main.scrollTop = 0; return }
    let located: HTMLElement | null = null
    let timer: number
    const observer = new MutationObserver(locate)
    function locate() {
      if (located) return
      const row = main?.querySelector<HTMLElement>('[data-setting="' + CSS.escape(focus) + '"]')
      if (!row) return
      observer.disconnect()
      for (let panel = row.closest('details'); panel; panel = panel.parentElement?.closest('details') ?? null) {
        panel.open = true
      }
      located = row
      row.tabIndex = -1
      row.dataset.located = ''
      const control = row.querySelector<HTMLElement>('input:not(:disabled),button:not(:disabled),[role="combobox"]')
      const target = control ?? row
      target.focus({ preventScroll: true })
      row.scrollIntoView({ block: 'center' })
      timer = window.setTimeout(() => { delete row.dataset.located }, 2000)
    }
    observer.observe(main, { childList: true, subtree: true })
    const frame = requestAnimationFrame(locate)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      if (located) delete located.dataset.located
    }
  }, [key, focus])
}

export default function SettingsPage({ mobileToggle }: { mobileToggle: ReactNode }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const { pathname } = useLocation()
  const section = settingsSectionForPath(pathname)
  const panel = panels[section]
  const failed = manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT')
  useSettingsFocus()
  return <VStack as="section" aria-label={t('settings.title')} width="100%" maxWidth={976}
    className="mx-auto shrink-0 px-4 py-5 sm:px-6 lg:px-9">
    <SettingsDrafts>
      <VStack as="section" key={section} aria-label={t(panel.label)} gap={5} className="@container/settings">
        <HStack align="center" gap={2}>{mobileToggle}<Heading level={2}>{t(panel.label)}</Heading></HStack>
        {failed && <Banner collapsible={false} status="error" title={t('settings.configFailed')} description={manager.error}>
          <HStack gap={2} wrap="wrap">
            <Button size="sm" label={t('settings.reload')} isDisabled={manager.loading} onClick={() => manager.load()} />
            {manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable &&
              <Button size="sm" label={t('settings.restore')} isDisabled={manager.loading} onClick={() => manager.load('restore')} />}
          </HStack>
        </Banner>}
        {section === 'general' && <><AppearancePanel /><ShortcutsPanel /></>}
        {section === 'instances' && !failed && (!desktop ? <Text>{t('settings.desktopRequired')}</Text> :
          manager.config ? <ManagerSettings key={JSON.stringify(manager.config.settings)} settings={manager.config.settings} /> :
            <Text role="status">{t('workspace.readingConfig')}</Text>)}
        {section === 'environment' && <EnvironmentPanel />}
        {section === 'maintenance' && <>
          <Text color="secondary">{t('settings.maintenanceDescription')}</Text>
          <SessionMaintenancePanel />
        </>}
        {section === 'agent' && <Suspense fallback={<Text role="status">{t('settings.loadingAssistant')}</Text>}><AssistantSettings /></Suspense>}
        {section === 'updates' && <UpdatePanel />}
      </VStack>
    </SettingsDrafts>
  </VStack>
}
