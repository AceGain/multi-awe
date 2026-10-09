import { Antigravity, Claude, OpenAI } from '@lobehub/icons'
import type { Profile } from '@multi-awe/shared'
import ChatGptSourceMark from './ChatGptSourceMark.mjs'

const marks = { chatgpt: OpenAI, antigravity: Antigravity, claude: Claude }
const sourceMarks = {
  chatgpt: <ChatGptSourceMark size="100%" />,
  antigravity: <Antigravity.Color size="100%" />,
  claude: <Claude.Color size="100%" />,
}

export default function InstanceMark({ profile, className }: { profile: Profile; className: string }) {
  const Mark = marks[profile.app]
  return <span aria-hidden="true" className={`inline-flex ${className}`}>
    {profile.source === 'default' ? sourceMarks[profile.app] : <Mark size="100%" color={profile.color} />}
  </span>
}
