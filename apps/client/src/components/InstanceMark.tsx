import { Antigravity, Claude, OpenAI } from '@lobehub/icons'
import type { Profile } from '@multi-awe/shared'

const marks = { chatgpt: OpenAI, antigravity: Antigravity, claude: Claude }

export default function InstanceMark({ profile, className }: { profile: Profile; className: string }) {
  const Mark = marks[profile.app]
  return <span aria-hidden="true" className={`inline-flex ${className}`}
    style={{ color: profile.source === 'default' ? undefined : profile.color }}>
    <Mark size="100%" />
  </span>
}
