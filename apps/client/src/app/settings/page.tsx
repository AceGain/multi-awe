// Copyright (c) Meta Platforms, Inc. and affiliates.
// Adapted from the Astryx settings-dialog page template for MultiAWE.
import { useLayoutEffect } from 'react'
import { Link, useLocation } from 'react-router'
import { BookOpen } from 'lucide-react'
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
import MaintenanceGuide from './MaintenanceGuide'
import { AdvancedPanel, DetectionPanel } from './EnvironmentPanel'
import CliPanel from './CliPanel'
import SettingsDrafts from './SettingsDrafts'
import AboutPanel from './AboutPanel'
import { panels, settingsSectionForPath } from './panels'
import { useTranslate } from '@/i18n'


// A result can target an asynchronously loaded form or a closed disclosure.
function useSettingsFocus() {
  const { key, pathname, state } = useLocation()
  const legacyFocus: Record<string, string> = {
    '/settings/updates': 'updates', '/settings/environment': 'environment',
  }
  const focus = state?.settingsFocus ?? legacyFocus[pathname]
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

export default function SettingsPage({ version }: { version: string }) {
  const t = useTranslate()
  const manager = useManagerStore()
  const { pathname, search, state } = useLocation()
  const section = settingsSectionForPath(pathname)
  const reading = section === 'maintenance' && new URLSearchParams(search).get('guide') === 'maintenance'
  const panel = panels[section]
  const failed = manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT')
  useSettingsFocus()
  const heading = <Heading level={2}>{t(panel.label)}</Heading>
  const header = section === 'maintenance' ? <HStack align="center" justify="between" wrap="wrap" gap={2}>
    {heading}
    <Link to="?guide=maintenance" replace state={{ openedFromWorkspace: state?.openedFromWorkspace }}
      className="inline-flex items-center gap-1.5 rounded text-sm text-(--color-text-info) hover:underline">
      <BookOpen size={16} aria-hidden="true" />{t('maintenance.guide')}
    </Link>
  </HStack> : heading

  return <VStack as="section" aria-label={t('settings.title')} width="100%" maxWidth={976}
    className="mx-auto shrink-0 px-4 py-5 sm:px-6 lg:px-9">
    <SettingsDrafts>
      <VStack as="section" key={section} aria-label={t(panel.label)} gap={5} className="@container/settings">
        {reading ? <MaintenanceGuide /> : section !== 'shortcuts' && header}
        {failed && !reading && <Banner collapsible={false} status="error" title={t('settings.configFailed')} description={manager.error}>
          <HStack gap={2} wrap="wrap">
            <Button size="sm" label={t('settings.reload')} isDisabled={manager.loading} onClick={() => manager.load()} />
            {manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable &&
              <Button size="sm" label={t('settings.restore')} isDisabled={manager.loading} onClick={() => manager.load('restore')} />}
          </HStack>
        </Banner>}
        {section === 'general' && <>
          <AppearancePanel />
          <AdvancedPanel />
        </>}
        {section === 'instances' && !failed && (!desktop ? <Text>{t('settings.desktopRequired')}</Text> :
          manager.config ? <><DetectionPanel /><ManagerSettings settings={manager.config.settings} /></> :
            <Text role="status">{t('workspace.readingConfig')}</Text>)}
        {section === 'shortcuts' && <ShortcutsPanel />}
        {section === 'cli' && <CliPanel />}
        {section === 'maintenance' && <div hidden={reading}>
          <SessionMaintenancePanel />
        </div>}
        {section === 'about' && <AboutPanel version={version} />}
      </VStack>
    </SettingsDrafts>
  </VStack>
}
