import { useId, type ReactNode } from 'react'
import { Card } from '@astryxdesign/core/Card'
import { Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/VStack'

export default function SettingsRow({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <Card variant="muted" width="100%" padding={4}>
      <VStack as="section" aria-labelledby={headingId} gap={3}>
        <Text as="h3" id={headingId} type="label">{title}</Text>
        {children}
      </VStack>
    </Card>
  )
}
