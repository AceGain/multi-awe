import { Icon } from '@astryxdesign/core/Icon'
import { SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { VStack } from '@astryxdesign/core/VStack'
import { useTranslate } from '@/i18n'
import { useOpenSettings, type SettingsSection } from '@/lib/settings-navigation'
import { panels, sectionIds } from './panels'
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'

type NavProps = { section: SettingsSection; closeDrawer: () => void }

export function SettingsFooter({ section, closeDrawer }: NavProps) {
  const t = useTranslate()
  const openSettings = useOpenSettings()
  return <SideNavSection title={t('settings.title')} isHeaderHidden>
    <SideNavItem label={t(panels.updates.label)} icon={<Icon icon={panels.updates.icon} size="sm" />}
      isSelected={section === 'updates'} onClick={() => { openSettings('updates'); closeDrawer() }} />
  </SideNavSection>
}

export default function SettingsNavigation({ section, collapsed, closeDrawer }: NavProps & { collapsed: boolean }) {
  const t = useTranslate()
  const openSettings = useOpenSettings()
  function selectPanel(id: SettingsSection, focus?: string) {
    openSettings(id, focus)
    closeDrawer()
  }
  const search = useSettingsSearch(selectPanel)
  return <>
    {!collapsed && <VStack gap={2} paddingBlockEnd={3}>
      <SettingsSearchInput search={search} />
      {search.isActive && <SettingsSearchResults search={search} />}
    </VStack>}
    {(collapsed || !search.isActive) && <SideNavSection title={t('settings.categories')} isHeaderHidden>
      {sectionIds.filter(id => id !== 'updates').map(id => <SideNavItem key={id} label={t(panels[id].label)}
        icon={<Icon icon={panels[id].icon} size="sm" />} isSelected={id === section}
        onClick={() => { search.setQuery(''); selectPanel(id) }} />)}
    </SideNavSection>}
  </>
}
