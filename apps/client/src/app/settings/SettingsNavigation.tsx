import { Icon } from '@astryxdesign/core/Icon'
import { SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav'
import { VStack } from '@astryxdesign/core/VStack'
import { useTranslate } from '@/i18n'
import { useOpenSettings, type SettingsSection } from '@/lib/settings-navigation'
import { panels, sectionIds } from './panels'
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch'

export default function SettingsNavigation({ section, collapsed, closeDrawer }: {
  section: SettingsSection
  collapsed: boolean
  closeDrawer: () => void
}) {
  const t = useTranslate()
  const openSettings = useOpenSettings()
  const search = useSettingsSearch(selectPanel)

  function selectPanel(id: SettingsSection) {
    if (id !== section) openSettings(id)
    closeDrawer()
  }

  return <>
    {!collapsed && <VStack gap={2} paddingInline={3} paddingBlockEnd={2}>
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
