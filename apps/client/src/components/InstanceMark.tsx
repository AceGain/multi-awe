import AntigravityColor from '@lobehub/icons/es/Antigravity/components/Color'
import Antigravity from '@lobehub/icons/es/Antigravity/components/Mono'
import ClaudeColor from '@lobehub/icons/es/Claude/components/Color'
import Claude from '@lobehub/icons/es/Claude/components/Mono'
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono'
import type { Profile } from '@multi-awe/shared'

const marks = { chatgpt: OpenAI, antigravity: Antigravity, claude: Claude }
const sourceMarks = {
  chatgpt: <OpenAI size="100%" />,
  antigravity: <AntigravityColor size="100%" />,
  claude: <ClaudeColor size="100%" />,
}

export function AppMark({ app }: { app: Profile['app'] }) {
  const Mark = marks[app]
  return <Mark size={17} aria-hidden="true" />
}

export default function InstanceMark({ profile, className }: { profile: Profile; className: string }) {
  const Mark = marks[profile.app]
  return <span aria-hidden="true" className={`inline-flex ${className}`}>
    {profile.source === 'default' ? sourceMarks[profile.app] : <Mark size="100%" color={profile.color} />}
  </span>
}
