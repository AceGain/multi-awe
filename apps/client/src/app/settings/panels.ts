import { ClockIcon, Cog6ToothIcon, CommandLineIcon, PaintBrushIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { matchPath } from 'react-router'
import { settingsPaths, type SettingsSection } from '@/lib/settings-navigation'
import type { MessageKey } from '@/i18n'

export const panels = {
  appearance: { label: 'settings.appearance', icon: PaintBrushIcon, description: 'settings.appearanceDescription' },
  general: { label: 'settings.general', icon: Cog6ToothIcon, description: 'settings.generalDescription' },
  shortcuts: { label: 'shortcuts.title', icon: CommandLineIcon, description: 'shortcuts.description' },
  maintenance: { label: 'settings.maintenance', icon: ClockIcon, description: 'settings.maintenanceDescription' },
  agent: { label: 'assistant.title', icon: SparklesIcon, description: 'settings.assistantDescription' },
} as const satisfies Record<SettingsSection, { label: MessageKey; icon: typeof PaintBrushIcon; description: MessageKey }>

export const sectionIds = Object.keys(panels) as SettingsSection[]

export function settingsSectionForPath(pathname: string): SettingsSection {
  return sectionIds.find(id => matchPath(settingsPaths[id], pathname)) ?? 'appearance'
}
