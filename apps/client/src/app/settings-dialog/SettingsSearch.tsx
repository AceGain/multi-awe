// Adapted from the Astryx settings-dialog template, © Meta Platforms, Inc. and affiliates.
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Bot, ChevronRight, Clock, Folder, FolderOpen, Globe, Monitor, Network, Paintbrush, PanelTopClose, Search } from 'lucide-react'
import { Icon } from '@astryxdesign/core/Icon'
import { ListItem } from '@astryxdesign/core/List'
import { Text } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { VStack } from '@astryxdesign/core/VStack'
import { createCommandSource } from '@/lib/command-search'
import type { SettingsSection } from '@/stores/settings-dialog'
import { panels } from './panels'

const settings = [
  { id: 'theme', panel: 'appearance', label: '界面主题', icon: Paintbrush, description: '跟随系统、浅色或深色' },
  { id: 'close', panel: 'general', label: '窗口行为', icon: PanelTopClose, description: '关闭窗口时隐藏到托盘或退出管理器' },
  { id: 'root', panel: 'general', label: '默认资料根目录', icon: FolderOpen, description: '新建实例的数据目录' },
  { id: 'proxy', panel: 'general', label: '网络代理', icon: Network, description: '默认代理模式、HTTP 地址和连接检查' },
  { id: 'environment', panel: 'general', label: '本机环境', icon: Monitor, description: 'ChatGPT、Antigravity 和 Claude 安装、配置目录和日志' },
  { id: 'maintenance', panel: 'maintenance', label: '登录维护', icon: Clock, description: 'ChatGPT、Antigravity 自动续期、执行间隔与最近结果' },
  { id: 'workspace', panel: 'agent', label: '助手目录', icon: Folder, description: '数据 · 文件工具和命令的工作目录' },
  { id: 'provider', panel: 'agent', label: 'AI 供应商', icon: Bot, description: 'API 地址、接口格式、API 密钥和默认模型' },
  { id: 'web', panel: 'agent', label: '网页搜索', icon: Globe, description: 'Tavily API 密钥' },
] satisfies { id: string; panel: SettingsSection; label: string; icon: typeof Search; description: string }[]

const source = createCommandSource(settings, {
  keywords: item => [panels[item.panel].label, item.description],
})

export function useSettingsSearch(onSelectPanel: (panel: SettingsSection) => void) {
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
  function select(panel: SettingsSection) {
    inputRef.current?.focus({ preventScroll: true })
    setQuery('')
    onSelectPanel(panel)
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
      select(current.panel)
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
  const active = search.results[search.activeIndex]
  return <TextInput ref={search.inputRef} label="搜索设置" isLabelHidden placeholder="搜索设置" size="sm"
    width="100%" hasClear startIcon={Search} role="combobox" aria-autocomplete="list"
    aria-controls={search.isActive ? search.listId : undefined} aria-expanded={search.isActive}
    aria-activedescendant={active ? search.optionId(active.id) : undefined}
    value={search.query} onChange={search.setQuery} onKeyDown={search.onKeyDown} />
}

export function SettingsSearchResults({ search }: { search: SettingsSearch }) {
  return <>
    <VStack as="ul" gap={0} id={search.listId} role="listbox" aria-label="搜索结果" isScrollable>
      {search.results.map((setting, index) => (
        <ListItem key={setting.id} id={search.optionId(setting.id)} role="option" aria-selected={index === search.activeIndex}
          label={setting.label} description={panels[setting.panel].label + ' · ' + setting.description}
          startContent={<Icon icon={setting.icon} size="sm" color="secondary" />}
          endContent={<Icon icon={ChevronRight} size="sm" color="secondary" />}
          isSelected={index === search.activeIndex} onMouseEnter={() => search.setActiveIndex(index)}
          onClick={() => search.select(setting.panel)} />
      ))}
    </VStack>
    {search.results.length === 0 && <VStack role="status" padding={2}>
      <Text type="supporting" color="secondary">没有找到匹配的设置</Text>
    </VStack>}
  </>
}
