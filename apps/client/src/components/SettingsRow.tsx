import { Children, Fragment, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Divider } from '@astryxdesign/core/Divider'
import { Heading, Text } from '@astryxdesign/core/Text'
import { HStack, VStack } from '@astryxdesign/core/Stack'

type SettingsGroupProps = {
  title: string
  description?: string
  children: ReactNode
  action?: ReactNode
  target?: string
  framed?: boolean
}

export function SettingsGroup({ title, description, children, action, target, framed }: SettingsGroupProps) {
  const rows = Children.toArray(children).map((child, index) => <Fragment key={index}>
    {index > 0 && <Divider />}
    <VStack paddingInline={framed ? 4 : 0} paddingBlock={3} gap={2}>{child}</VStack>
  </Fragment>)
  return <VStack as="section" aria-label={title} gap={framed ? 2 : 1} data-setting={target}>
    <HStack align="center" justify="between" wrap="wrap" gap={2}>
      <Heading level={3}>{title}</Heading>
      {action}
    </HStack>
    {description && <Text type="supporting" color="secondary">{description}</Text>}
    <VStack gap={0} className={framed ? 'rounded-lg border border-(--color-border)' : undefined}>
      {rows}
    </VStack>
  </VStack>
}

type ItemProps = { icon?: ReactNode; label: string; description?: ReactNode; status?: ReactNode; end?: ReactNode; target?: string }

export function SettingsItem({ icon, label, description, status, end, target }: ItemProps) {
  return <HStack align="center" gap={3} data-setting={target}>
    {icon && <HStack justify="center" className="w-5 shrink-0 text-muted-foreground" aria-hidden="true">{icon}</HStack>}
    <HStack align="center" wrap="wrap" gap={1} className="min-w-0 flex-1">
      <VStack gap={0.5} className="min-w-0 grow basis-48">
        <Text weight="medium" className="wrap-anywhere">{label}</Text>
        {typeof description === 'string' ? <Text type="supporting" color="secondary" className="wrap-anywhere">{description}</Text> : description}
      </VStack>
      {status}
    </HStack>
    {end}
  </HStack>
}

export function SettingsDisclosure({ children, defaultOpen = false, ...item }: Omit<ItemProps, 'end'> & {
  children: ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return <details className="group/setting min-w-0" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="-mx-2 -my-1 cursor-pointer list-none rounded-md px-2 py-1 hover:bg-muted focus-visible:outline-2">
      <SettingsItem {...item} end={<ChevronDown size={16} aria-hidden="true"
        className="shrink-0 text-muted-foreground motion-safe:transition-transform group-open/setting:rotate-180" />} />
    </summary>
    <VStack className="mt-3 min-w-0 border-t pt-3" gap={3}>{children}</VStack>
  </details>
}
