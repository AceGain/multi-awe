import { CalendarClock, Info, Layers, MonitorCog, Settings2, Sparkles } from 'lucide-react'
import { matchPath } from 'react-router'
import { settingsPaths, type SettingsSection } from '@/lib/settings-navigation'
import type { MessageKey } from '@/i18n'

export const panels = {
  general: { label: 'settings.general', icon: Settings2 },
  instances: { label: 'settings.instances', icon: Layers },
  maintenance: { label: 'settings.maintenance', icon: CalendarClock },
  agent: { label: 'assistant.title', icon: Sparkles },
  environment: { label: 'settings.environment', icon: MonitorCog },
  updates: { label: 'settings.updates', icon: Info },
} as const satisfies Record<SettingsSection, { label: MessageKey; icon: typeof Settings2 }>

export const sectionIds = Object.keys(panels) as SettingsSection[]

export function settingsSectionForPath(pathname: string): SettingsSection {
  return sectionIds.find(id => matchPath(settingsPaths[id], pathname)) ?? 'general'
}
