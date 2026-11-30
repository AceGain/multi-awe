import { useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Field } from '@astryxdesign/core/Field'
import { TextInput } from '@astryxdesign/core/TextInput'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import type { ProfileInput, ProxyConfig } from '@multi-awe/shared'
import { native } from '@/services/native'
import type { fieldError } from '@/lib/field-error'

export default function ProxyFields({ value, onChange, status, id = 'proxy', label = '网络代理', disabled = false, app }: {
  app?: ProfileInput['app']
  id?: string
  label?: string
  disabled?: boolean
  value: ProxyConfig
  onChange: (value: ProxyConfig) => void
  status: ReturnType<typeof fieldError>
}) {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState('')
  function update(next: ProxyConfig) {
    setResult('')
    onChange(next)
  }
  async function checkProxy() {
    setChecking(true)
    try {
      const data = await native<{ message: string; address: string | null }>({ action: 'checkProxy', proxy: value, app })
      setResult(data.address ? data.address + ' · ' + data.message : data.message)
    } catch (reason) {
      setResult(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setChecking(false)
    }
  }
  return (
    <Field label={label} inputID={id} isGroupLabel
      labelTooltip="启动时应用到桌面应用和本地后端。代理变更下次启动生效。">
      <div className="flex flex-col items-start gap-2">
        <SegmentedControl id={id} isDisabled={disabled} label={label} value={value.mode}
          onChange={mode => update({ ...value, mode: mode as ProxyConfig['mode'] })}>
          <SegmentedControlItem value="system" label="跟随系统" />
          <SegmentedControlItem value="manual" label="手动指定" />
          <SegmentedControlItem value="direct" label="直连" />
        </SegmentedControl>
        {value.mode === 'manual' && (
          <TextInput id={id + '-url'} isDisabled={disabled} label="HTTP 代理地址" isLabelHidden width="100%"
            placeholder="http://127.0.0.1:7890" value={value.url} status={status}
            onChange={url => update({ ...value, url })} />
        )}
        <Button size="sm" label={checking ? '检查中…' : '检查代理'} isDisabled={disabled || checking} onClick={checkProxy} />
        {result && <p role="status">{result}</p>}
      </div>
    </Field>
  )
}
