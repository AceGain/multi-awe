import { Antigravity, Claude, OpenAI } from '@lobehub/icons'
import type { Profile } from '@multi-awe/shared'

const marks = { chatgpt: OpenAI, antigravity: Antigravity, claude: Claude }
const sourceMarks = {
  chatgpt: <OpenAI size="100%" />,
  antigravity: <Antigravity.Color size="100%" />,
  claude: <Claude.Color size="100%" />,
}

export function AppMark({ app, branded = false }: { app: Profile['app']; branded?: boolean }) {
  if (branded) return <span aria-hidden="true" className="inline-flex size-5">{sourceMarks[app]}</span>
  const Mark = marks[app]
  return <Mark size={17} aria-hidden="true" />
}

export default function InstanceMark({ profile, className }: { profile: Profile; className: string }) {
  const Mark = marks[profile.app]
  return <span aria-hidden="true" className={`inline-flex ${className}`}>
    {profile.source === 'default' ? sourceMarks[profile.app] : <Mark size="100%" color={profile.color} />}
  </span>
}
