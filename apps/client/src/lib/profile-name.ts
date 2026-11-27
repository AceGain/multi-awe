import { appLabels, type Profile, type ProfileInput } from '@multi-awe/shared'

export function suggestProfileName(app: ProfileInput['app'], source: ProfileInput['source'], profiles: readonly Profile[]) {
  const label = appLabels[app]
  const names = new Set(profiles.map(profile => profile.name.toLowerCase()))
  if (source === 'default' && !names.has(label.toLowerCase() + ' a')) return label + ' A'
  let number = profiles.filter(profile => profile.app === app).length + 1
  while (names.has((label + ' ' + number).toLowerCase())) number++
  return label + ' ' + number
}
