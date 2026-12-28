import { Icon } from '@astryxdesign/core/Icon'
import { SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { VStack } from '@astryxdesign/core/VStack'
import { useTranslate } from '@/i18n'
import { useOpenSettings, type SettingsSection } from '@/lib/settings-navigation'
import { panels, sectionIds } from './panels'
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'

type NavProps = { section: SettingsSection; collapsed: boolean; closeDrawer: () => void }

export default function SettingsNavigation({ section, collapsed, closeDrawer }: NavProps) {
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
      {sectionIds.map(id => <SideNavItem key={id} label={t(panels[id].label)}
        icon={<Icon icon={panels[id].icon} size="sm" />} isSelected={id === section}
        onClick={() => { search.setQuery(''); selectPanel(id) }} />)}
    </SideNavSection>}
  </>
}
