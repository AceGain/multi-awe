// Adapted from the Astryx settings-dialog template, © Meta Platforms, Inc. and affiliates.
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Bot, ChevronRight, Clock, Folder, FolderOpen, Globe, Keyboard, Languages, Monitor, Network, Paintbrush, PanelTopClose, Plug, Power, RefreshCw, Search } from 'lucide-react'
import { Icon } from '@astryxdesign/core/Icon'
import { ListItem } from '@astryxdesign/core/List'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { VStack } from '@astryxdesign/core/VStack'
import { navigationActions, shortcutLabels, shortcutLabel } from '@/lib/navigation-shortcuts'
import { usePreferencesStore } from '@/stores/preferences'
import { createCommandSource } from '@/lib/command-search'
import type { SettingsSection } from '@/lib/settings-navigation'
import { panels } from './panels'
import { useTranslate, type MessageKey } from '@/i18n'

const settings = [
  { id: 'shortcuts', panel: 'general', label: 'shortcuts.title', icon: Keyboard, description: 'shortcuts.description' },
  { id: 'language', panel: 'general', label: 'appearance.language', icon: Languages, description: 'appearance.languageDescription' },
  { id: 'theme', panel: 'general', label: 'appearance.theme', icon: Paintbrush, description: 'settings.searchTheme' },
  { id: 'close', panel: 'general', label: 'settings.windowBehavior', icon: PanelTopClose, description: 'settings.searchClose' },
  { id: 'root', panel: 'instances', label: 'settings.defaultRoot', icon: FolderOpen, description: 'settings.searchRoot' },
  { id: 'proxy', panel: 'instances', label: 'settings.proxy', icon: Network, description: 'settings.searchProxy' },
  { id: 'environment', panel: 'environment', label: 'settings.environment', icon: Monitor, description: 'settings.searchEnvironment' },
  { id: 'config', panel: 'environment', label: 'settings.configFolder', icon: Folder, description: 'settings.managerData' },
  { id: 'logs', panel: 'environment', label: 'settings.logs', icon: Folder, description: 'settings.openLogs' },
  { id: 'quit', panel: 'environment', label: 'settings.quit', icon: Power, description: 'settings.onExitHelp' },
  { id: 'reset', panel: 'environment', label: 'settings.reset', icon: RefreshCw, description: 'settings.reset' },
  { id: 'updates', panel: 'updates', label: 'updates.title', icon: RefreshCw, description: 'updates.check' },
  { id: 'guide', panel: 'updates', label: 'settings.guide', icon: FolderOpen, description: 'settings.resources' },
  { id: 'privacy', panel: 'updates', label: 'settings.privacy', icon: FolderOpen, description: 'settings.resources' },
  { id: 'releases', panel: 'updates', label: 'settings.releases', icon: FolderOpen, description: 'settings.resources' },
  { id: 'maintenance', panel: 'maintenance', label: 'settings.maintenance', icon: Clock, description: 'settings.searchMaintenance' },
  { id: 'workspace', panel: 'agent', label: 'settings.workspace', icon: Folder, description: 'settings.searchWorkspace' },
  { id: 'provider', panel: 'agent', label: 'settings.provider', icon: Plug, description: 'settings.searchProvider' },
  { id: 'model', panel: 'agent', label: 'settings.model', icon: Bot, description: 'settings.searchModel' },
  { id: 'runtime', panel: 'agent', label: 'settings.runtime', icon: Clock, description: 'model.timeout' },
  { id: 'web', panel: 'agent', label: 'settings.webSearch', icon: Globe, description: 'settings.searchWeb' },
] satisfies { id: string; panel: SettingsSection; label: MessageKey; icon: typeof Search; description: MessageKey }[]

export function useSettingsSearch(onSelectPanel: (panel: SettingsSection, focus: string) => void) {
  const t = useTranslate()
  const { shortcuts } = usePreferencesStore()
  const source = useMemo(() => createCommandSource([
    ...settings.map(item => ({ ...item, label: t(item.label), description: t(item.description) })),
    ...navigationActions.map(action => ({
      id: 'key-' + action, panel: 'general' as const, label: t(shortcutLabels[action]), icon: Keyboard,
      description: shortcutLabel(shortcuts[action]),
    })),
  ], { keywords: item => [
    t(panels[item.panel].label), item.description, item.description.replaceAll('+', ' '),
    ...(item.id === 'config' ? [t('settings.openConfig')] : []),
    ...(item.id === 'runtime' ? [t('model.maxRetries'), t('model.maxSteps')] : []),
    ...(item.id === 'updates' ? [t('settings.searchUpdates')] : []),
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
