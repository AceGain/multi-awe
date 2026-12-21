import { useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { Field } from '@astryxdesign/core/Field'
import { TextInput } from '@astryxdesign/core/TextInput'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import type { ProfileInput, ProxyConfig } from '@multi-awe/shared'
import { native, nativeMessage, type NativeMessage } from '@/services/native'
import type { fieldError } from '@/lib/field-error'
import { useTranslate } from '@/i18n'

export default function ProxyFields({ value, onChange, status, id = 'proxy', label: labelProp, description, disabled = false, app, sourceInstance }: {
  app?: ProfileInput['app']
  sourceInstance?: boolean
  id?: string
  label?: string
  description?: string
  disabled?: boolean
  value: ProxyConfig
  onChange: (value: ProxyConfig) => void
  status: ReturnType<typeof fieldError>
}) {
  const t = useTranslate()
  const label = labelProp ?? t('settings.proxy')
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState('')
  function update(next: ProxyConfig) {
    setResult('')
    onChange(next)
  }
  async function checkProxy() {
    setChecking(true)
    try {
      const data = await native<NativeMessage & { address: string | null }>({ action: 'checkProxy', proxy: value, app })
      setResult([data.address, nativeMessage(data)].filter(Boolean).join(' · '))
    } catch (reason) {
      setResult(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setChecking(false)
    }
  }
  const modes = <SegmentedControl id={id} isDisabled={disabled} label={label} value={value.mode}
    onChange={mode => update({ ...value, mode: mode as ProxyConfig['mode'] })}>
    <SegmentedControlItem value="system" label={t('proxy.system')} />
    <SegmentedControlItem value="manual" label={t('proxy.manual')} />
    <SegmentedControlItem value="direct" label={t('proxy.direct')} />
  </SegmentedControl>
  const address = value.mode === 'manual' && <TextInput id={id + '-url'} isDisabled={disabled} label={t('proxy.address')}
    isLabelHidden width="100%" placeholder="http://127.0.0.1:7890" value={value.url} status={status}
    onChange={url => update({ ...value, url })} />
  const check = <Button size="sm" label={checking ? t('proxy.checking') : t('proxy.check')}
    isDisabled={disabled || checking} onClick={checkProxy} />
  const feedback = result && <Text role="status" className="break-all">{result}</Text>
  if (description) return <VStack gap={3}>
    <HStack align="center" justify="between" wrap="wrap" gap={3}>
      <VStack className="grow basis-60" gap={1}>
        <Text weight="semibold">{label}</Text>
        <Text type="supporting" color="secondary">{description}</Text>
      </VStack>
      <VStack className="scrollable-settings max-w-full" isScrollable>{modes}</VStack>
    </HStack>
    <HStack align="start" wrap="wrap" gap={2}>
      {address && <VStack className="min-w-0 grow basis-60">{address}</VStack>}
      {check}
    </HStack>
    {feedback}
  </VStack>
  return <Field label={label} inputID={id} isGroupLabel
    labelTooltip={t(sourceInstance ? 'proxy.sourceStartupHelp' : 'proxy.startupHelp')}>
    <VStack align="start" gap={2}>
      {modes}
      {address}
      {check}
      {feedback}
    </VStack>
  </Field>
}
