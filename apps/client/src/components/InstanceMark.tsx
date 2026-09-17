import { Asterisk, Orbit } from 'lucide-react'
import type { Profile } from '@multi-awe/shared'
import chatgptMark from '@/assets/chatgpt-mark.png'

export default function InstanceMark({ profile, className }: { profile: Profile; className: string }) {
  const color = profile.source === 'default' ? undefined : profile.color
  if (profile.app === 'antigravity') return <Orbit aria-hidden="true" className={className} style={{ color }} />
  if (profile.app === 'claude') return <Asterisk aria-hidden="true" className={className} style={{ color }} />
  return <span aria-hidden="true" className={className + ' block bg-current'}
    style={{ color, mask: 'url(' + chatgptMark + ') center / contain no-repeat' }} />
}
