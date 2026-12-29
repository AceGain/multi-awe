import { CalendarClock, Info, Keyboard, Layers, Plug, Settings2 } from 'lucide-react'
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
  about: { label: 'settings.about', icon: Info },
} as const satisfies Record<SettingsSection, { label: MessageKey; icon: typeof Settings2 }>

export const sectionIds = (Object.keys(panels) as SettingsSection[]).filter(id => desktop || id !== 'cli')

export const aboutGroups = [
  {
    title: 'updates.title',
    items: [
      { id: 'releases', label: 'settings.releases', hint: 'about.releasesHint', path: 'releases' },
    ],
  },
  {
    title: 'about.support',
    items: [
      { id: 'guide', label: 'settings.guide', hint: 'about.guideHint', path: 'blob/main/docs/user-guide.md' },
      { id: 'issues', label: 'about.issues', hint: 'about.issuesHint', path: 'issues' },
    ],
  },
  {
    title: 'about.project',
    items: [
      { id: 'repository', label: 'about.repository', hint: 'about.repositoryHint', path: '' },
      { id: 'privacy', label: 'settings.privacy', hint: 'about.privacyHint', path: 'blob/main/docs/privacy-policy.md' },
      { id: 'licenses', label: 'about.licenses', hint: 'about.licensesHint', path: null },
    ],
  },
] as const

export const integrations = [
  {
    title: 'Skill',
    path: { id: 'skill-path', panel: 'cli', key: 'skill', label: 'cli.directory', description: 'cli.skill' },
    example: { id: 'skill-prompt', panel: 'cli', label: 'cli.skillTitle', description: 'cli.copyPrompt', help: 'cli.skillHelp' },
  },
  {
    title: 'CLI',
    path: { id: 'cli-path', panel: 'cli', key: 'path', label: 'cli.command', description: 'cli.path' },
    example: { id: 'cli-command', panel: 'cli', label: 'cli.shellTitle', description: 'cli.copyCommand', help: 'cli.shellHelp' },
  },
] as const

export function settingsSectionForPath(pathname: string): SettingsSection {
  if (matchPath('/settings/environment', pathname)) return 'instances'
  if (matchPath('/settings/updates', pathname)) return 'about'
  return sectionIds.find(id => matchPath(settingsPaths[id], pathname)) ?? 'general'
}
