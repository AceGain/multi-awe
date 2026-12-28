// Adapted from the Astryx settings-dialog template, © Meta Platforms, Inc. and affiliates.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronRight, Clock, Folder, FolderOpen, Keyboard, Languages, Monitor, Network, Paintbrush, PanelTopClose, RefreshCw, Search } from 'lucide-react'
import { Icon } from '@astryxdesign/core/Icon'
import { ListItem } from '@astryxdesign/core/List'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { VStack } from '@astryxdesign/core/VStack'
import { navigationActions, shortcutLabels, shortcutLabel } from '@/lib/navigation-shortcuts'
import { usePreferencesStore } from '@/stores/preferences'
import { createCommandSource } from '@/lib/command-search'
import type { SettingsSection } from '@/lib/settings-navigation'
import { integrations, panels, sectionIds } from './panels'
import { useTranslate, type MessageKey } from '@/i18n'

const settings = [
  { id: 'shortcuts', panel: 'shortcuts', label: 'shortcuts.title', icon: Keyboard, description: 'shortcuts.description' },
  { id: 'language', panel: 'general', label: 'appearance.language', icon: Languages, description: 'appearance.languageDescription' },
  { id: 'theme', panel: 'general', label: 'appearance.theme', icon: Paintbrush, description: 'settings.searchTheme' },
  { id: 'close', panel: 'general', label: 'settings.windowBehavior', icon: PanelTopClose, description: 'settings.searchClose' },
  { id: 'root', panel: 'instances', label: 'settings.defaultRoot', icon: FolderOpen, description: 'settings.searchRoot' },
  { id: 'proxy', panel: 'instances', label: 'settings.defaultProxy', icon: Network, description: 'settings.searchProxy' },
  { id: 'environment', panel: 'instances', label: 'settings.detection', icon: Monitor, description: 'settings.searchEnvironment' },
  { id: 'config', panel: 'general', label: 'settings.configFolder', icon: Folder, description: 'settings.advanced' },
  { id: 'logs', panel: 'general', label: 'settings.logs', icon: Folder, description: 'settings.openLogs' },
  { id: 'reset', panel: 'general', label: 'settings.reset', icon: RefreshCw, description: 'settings.reset' },
  ...(sectionIds.includes('cli') ? integrations.flatMap(({ path, example }) => [path, example]) : []),
  { id: 'updates', panel: 'general', label: 'updates.title', icon: RefreshCw, description: 'updates.check' },
  { id: 'guide', panel: 'general', label: 'settings.guide', icon: FolderOpen, description: 'settings.about' },
  { id: 'privacy', panel: 'general', label: 'settings.privacy', icon: FolderOpen, description: 'settings.about' },
  { id: 'releases', panel: 'general', label: 'settings.releases', icon: FolderOpen, description: 'settings.about' },
  { id: 'maintenance', panel: 'maintenance', label: 'settings.maintenance', icon: Clock, description: 'settings.searchMaintenance' },
] satisfies { id: string; panel: SettingsSection; label: MessageKey; icon: typeof Search; description: MessageKey }[]

export function useSettingsSearch(onSelectPanel: (panel: SettingsSection, focus: string) => void) {
  const t = useTranslate()
  const { shortcuts } = usePreferencesStore()
  const source = useMemo(() => createCommandSource([
    ...settings.map(item => ({ ...item, label: t(item.label), description: t(item.description) })),
    ...navigationActions.map(action => ({
      id: 'key-' + action, panel: 'shortcuts' as const, label: t(shortcutLabels[action]), icon: Keyboard,
      description: shortcutLabel(shortcuts[action]),
    })),
  ], { keywords: item => [
    t(panels[item.panel].label),
    ...(item.panel === 'cli' ? [t('help' in item ? 'cli.usage' : 'cli.locations')] : []),
    item.description, item.description.replaceAll('+', ' '),
    ...(item.panel === 'instances' ? [t('settings.previousInstances')] : []),
    ...(['root', 'proxy'].includes(item.id) ? [t('settings.newDefaults'), t('settings.previousNewDefaults')] : []),
    ...(item.id === 'root' ? [t('settings.previousDefaultRoot')] : []),
    ...(item.id === 'proxy' ? [t('settings.proxy'), t('settings.previousDefaultProxy')] : []),
    ...(['config', 'logs', 'reset'].includes(item.id) ? [t('settings.advanced'), t('settings.previousAdvanced')] : []),
    ...(item.id === 'config' ? [t('settings.openConfig')] : []),
    ...(item.id === 'updates' ? [t('settings.searchUpdates'), t('settings.about')] : []),
    ...(item.id === 'theme' ? [t('settings.appearance')] : []),
  ] }), [t, shortcuts])
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, updateQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const isActive = !!query.trim()
  const results = isActive ? source.search(query) : []
  const optionId = (id: string) => listId + '-' + id
  function setQuery(value: string) {
    updateQuery(value)
    setActiveIndex(0)
  }
  function select(panel: SettingsSection, id: string) {
    inputRef.current?.focus({ preventScroll: true })
    setQuery('')
    onSelectPanel(panel, id)
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      return
    }
    const current = results[activeIndex]
    if (!current) return
    if (event.key === 'Enter') {
      event.preventDefault()
      select(current.panel, current.id)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = (activeIndex + step + results.length) % results.length
      setActiveIndex(next)
      document.getElementById(optionId(results[next].id))?.scrollIntoView({ block: 'nearest' })
    }
  }
  return { query, setQuery, isActive, results, activeIndex, setActiveIndex, listId, inputRef, optionId, select, onKeyDown }
}

export type SettingsSearch = ReturnType<typeof useSettingsSearch>

export function SettingsSearchInput({ search }: { search: SettingsSearch }) {
  const t = useTranslate()
  const active = search.results[search.activeIndex]
  return <TextInput ref={search.inputRef} label={t('settings.search')} isLabelHidden placeholder={t('settings.search') + '…'} size="sm"
    width="100%" hasClear startIcon={Search} role="combobox" aria-autocomplete="list"
    aria-controls={search.isActive ? search.listId : undefined} aria-expanded={search.isActive}
    aria-activedescendant={active ? search.optionId(active.id) : undefined}
    value={search.query} onChange={search.setQuery} onKeyDown={search.onKeyDown} />
}

export function SettingsSearchResults({ search }: { search: SettingsSearch }) {
  const t = useTranslate()
  return <>
    <VStack as="ul" gap={0} id={search.listId} role="listbox" aria-label={t('settings.searchResults')} isScrollable>
      {search.results.map((setting, index) => (
        <ListItem key={setting.id} id={search.optionId(setting.id)} role="option" aria-selected={index === search.activeIndex}
          label={setting.label} description={t(panels[setting.panel].label) + (setting.description === setting.label ? '' : ' · ' + setting.description)}
          startContent={<Icon icon={setting.icon} size="sm" color="secondary" />}
          endContent={<Icon icon={ChevronRight} size="sm" color="secondary" />}
          isSelected={index === search.activeIndex} onMouseEnter={() => search.setActiveIndex(index)}
          onClick={() => search.select(setting.panel, setting.id)} />
      ))}
    </VStack>
    {search.results.length === 0 && <VStack role="status" padding={2}>
      <Text type="supporting" color="secondary">{t('settings.noResults')}</Text>
    </VStack>}
  </>
}
