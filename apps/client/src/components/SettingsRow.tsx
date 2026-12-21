import { Children, Fragment, type ReactNode } from 'react'
import { Divider } from '@astryxdesign/core/Divider'
import { Heading } from '@astryxdesign/core/Text'
import { HStack, VStack } from '@astryxdesign/core/Stack'

type SettingsGroupProps = { title: string; children: ReactNode; action?: ReactNode; target?: string; compact?: boolean }

export function SettingsGroup({ title, children, action, target, compact }: SettingsGroupProps) {
  return <VStack as="section" aria-label={title} gap={2} data-setting={target}>
    <HStack align="center" justify="between" wrap="wrap" gap={2}>
      <Heading level={3}>{title}</Heading>
      {action}
    </HStack>
    <VStack gap={0} className="rounded-lg border border-(--color-border)">
      {Children.map(children, (child, index) => child && <Fragment>
        {index > 0 && <Divider />}
        <VStack paddingInline={4} paddingBlock={compact ? 1.5 : 3} gap={2}>{child}</VStack>
      </Fragment>)}
    </VStack>
  </VStack>
}

export default function SettingsRow({ children, ...props }: SettingsGroupProps) {
  return <SettingsGroup {...props}><VStack gap={3}>{children}</VStack></SettingsGroup>
}
