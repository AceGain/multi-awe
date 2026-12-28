import { CalendarClock, Folder, Keyboard, Layers, Plug, Settings2, Terminal } from 'lucide-react'
import { matchPath } from 'react-router'
import { settingsPaths, type SettingsSection } from '@/lib/settings-navigation'
import { desktop } from '@/services/native'
import type { MessageKey } from '@/i18n'

export const panels = {
  general: { label: 'settings.general', icon: Settings2 },
  instances: { label: 'settings.instances', icon: Layers },
  shortcuts: { label: 'shortcuts.title', icon: Keyboard },
  maintenance: { label: 'settings.maintenance', icon: CalendarClock },
  cli: { label: 'cli.tools', icon: Plug },
} as const satisfies Record<SettingsSection, { label: MessageKey; icon: typeof Settings2 }>

export const sectionIds = (Object.keys(panels) as SettingsSection[]).filter(id => desktop || id !== 'cli')

export const integrations = [
  {
    title: 'Skill',
    path: { id: 'skill-path', panel: 'cli', key: 'skill', label: 'cli.directory', icon: Folder, description: 'cli.skill' },
    example: { id: 'skill-prompt', panel: 'cli', label: 'cli.skillTitle', icon: Folder, description: 'cli.copyPrompt', help: 'cli.skillHelp' },
  },
  {
    title: 'CLI',
    path: { id: 'cli-path', panel: 'cli', key: 'path', label: 'cli.command', icon: Terminal, description: 'cli.path' },
    example: { id: 'cli-command', panel: 'cli', label: 'cli.shellTitle', icon: Terminal, description: 'cli.copyCommand', help: 'cli.shellHelp' },
  },
] as const

export function settingsSectionForPath(pathname: string): SettingsSection {
  if (matchPath('/settings/environment', pathname)) return 'instances'
  return sectionIds.find(id => matchPath(settingsPaths[id], pathname)) ?? 'general'
}
