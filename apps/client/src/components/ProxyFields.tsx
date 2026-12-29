import { useEffect, useRef, useState } from 'react'
import * as v from 'valibot'
import { Activity } from 'lucide-react'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Tooltip } from '@astryxdesign/core/Tooltip'
import { VStack } from '@astryxdesign/core/Stack'
import { Field } from '@astryxdesign/core/Field'
import { TextInput } from '@astryxdesign/core/TextInput'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { inputLimits, type ProfileInput, type ProxyConfig } from '@multi-awe/shared'
import { native, nativeMessage, type NativeMessage } from '@/services/native'
import { useTranslate } from '@/i18n'

type ProxyMode = ProxyConfig['mode']
type Endpoint = { ip: string; port: string }
const ipAddress = v.pipe(v.string(), v.ip())

function splitEndpoint(url: string): Endpoint {
  if (!url) return { ip: '', port: '' }
  try {
    const { hostname, port } = new URL(url)
    return { ip: hostname.replace(/^\[|\]$/g, ''), port: port || '80' }
  } catch {
    return { ip: '', port: '' }
  }
}

function useProxyCheck(value: ProxyConfig, app?: ProfileInput['app']) {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<{ message: string; failed: boolean }>()
  const request = useRef(0)

  function clear() {
    request.current++
    setChecking(false)
    setResult(undefined)
  }
  useEffect(() => { clear() }, [app])

  async function checkProxy() {
    const current = ++request.current
    setChecking(true)
    setResult(undefined)
    try {
      const data = await native<NativeMessage & { address: string | null }>({ action: 'checkProxy', proxy: { ...value }, app })
      if (current === request.current) {
        setResult({ message: [data.address, nativeMessage(data)].filter(Boolean).join(' · '), failed: false })
      }
    } catch (reason) {
      if (current === request.current) {
        setResult({ message: reason instanceof Error ? reason.message : String(reason), failed: true })
      }
    } finally {
      if (current === request.current) setChecking(false)
    }
  }
  return { checking, result, checkProxy, clear }
}

function endpointValue({ ip, port }: Endpoint, originalHost: string) {
  ip = ip.trim()
  port = port.trim()
  // Keep the hostname of an existing proxy when only its port is edited.
  const ipValid = !!ip && (ip === originalHost || v.is(ipAddress, ip))
  const portValid = /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= inputLimits.portMax
  const host = ip.includes(':') ? '[' + ip + ']' : ip
  const url = ipValid && portValid ? 'http://' + host + ':' + Number(port) : ''
  return { ipValid, portValid, url }
}

type ProxyFieldsProps = { value: ProxyConfig; disabled: boolean } & (
  | { app?: never; onSave: (proxy: ProxyConfig) => Promise<boolean> }
  | {
    app: ProfileInput['app']
    sourceInstance: boolean
    originalUrl: string
    invalid: boolean
    onChange: (proxy: ProxyConfig) => void
  }
)

export default function ProxyFields(props: ProxyFieldsProps) {
  const { value, disabled } = props
  const t = useTranslate()
  const [draft, setDraft] = useState<Endpoint>()
  const [showErrors, setShowErrors] = useState(false)
  const id = props.app ? 'proxy' : 'default-proxy'
  const label = t('settings.defaultProxy')
  const saved = splitEndpoint(props.app ? props.originalUrl : value.url)
  const fields = draft ?? (props.app ? splitEndpoint(value.url) : saved)
  const mode = !props.app && draft ? 'manual' : value.mode
  const { ipValid, portValid, url } = endpointValue(fields, saved.ip)
  const errors = showErrors || (props.app && props.invalid)
  const proxy: ProxyConfig = mode === 'manual' && draft ? { mode, url } : value
  const { checking, result, checkProxy, clear } = useProxyCheck(proxy, props.app)

  function changeMode(next: ProxyMode) {
    clear()
    setShowErrors(false)
    if (props.app) {
      props.onChange({ mode: next, url: draft ? url : value.url })
    } else if (next === 'manual' && !url) {
      setDraft(fields)
    } else {
      setDraft(undefined)
      void props.onSave({ mode: next, url: draft && url ? url : value.url })
    }
  }

  function edit(next: Endpoint) {
    clear()
    setDraft(next)
    // An incomplete endpoint must invalidate the form instead of submitting its previous URL.
    if (props.app) props.onChange({ mode: 'manual', url: endpointValue(next, saved.ip).url })
  }

  async function commit() {
    if (!draft) return
    setShowErrors(!url)
    if (!props.app && url && await props.onSave(proxy)) setDraft(undefined)
  }

  return <Field label={label} inputID={id} isGroupLabel
    labelTooltip={props.app ? t(props.sourceInstance ? 'proxy.sourceStartupHelp' : 'proxy.startupHelp') : undefined}>
    <VStack gap={1} className="@container/proxy min-w-0">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @max-sm/proxy:[&_[role=radio]]:basis-auto">
        <SegmentedControl id={id} layout="fill" isDisabled={disabled} label={label} value={mode}
          onChange={next => changeMode(next as ProxyMode)}>
          <SegmentedControlItem value="system" label={t('proxy.system')} />
          <SegmentedControlItem value="manual" label={t('proxy.manual')} />
          <SegmentedControlItem value="direct" label={t('proxy.direct')} />
        </SegmentedControl>
        <Tooltip content={t('proxy.check')} placement="start">
          <IconButton type="button" label={t('proxy.check')} icon={<Activity size={16} />} isLoading={checking}
            isDisabled={!!(props.app && disabled) || (mode === 'manual' && !url)} onClick={checkProxy} />
        </Tooltip>
        {mode === 'manual' && <div className="col-span-full grid min-w-0 grid-cols-[minmax(0,1fr)_clamp(6.5rem,30%,13rem)] items-start gap-3 @max-xs/proxy:gap-2"
          onBlur={event => {
            const next = event.relatedTarget
            if (!event.currentTarget.contains(next) && !next?.closest('[role="radiogroup"]')) void commit()
          }}
          onKeyDown={event => {
            if (props.app || event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur()
            if (event.key === 'Escape') {
              clear()
              setDraft(undefined)
              setShowErrors(false)
            }
          }}>
          <TextInput id={id + '-ip'} label={t('proxy.ip')} placeholder="127.0.0.1" width="100%" isDisabled={disabled}
            containerClassName={inlineField} statusVariant="detached" value={fields.ip} onChange={ip => edit({ ...fields, ip })}
            status={errors && !ipValid ? { type: 'error', message: t('proxy.invalidIp') } : undefined} />
          <TextInput id={id + '-port'} label={t('proxy.port')} placeholder="7890" inputMode="numeric" width="100%" isDisabled={disabled}
            containerClassName={inlineField} statusVariant="detached" value={fields.port} onChange={port => edit({ ...fields, port })}
            status={errors && !portValid ? { type: 'error', message: t('proxy.invalidPort') } : undefined} />
        </div>}
      </div>
      {result && <p role="status" className={'text-xs wrap-anywhere ' +
        (result.failed ? 'text-(--color-text-error)' : 'text-(--color-text-success)')}>{result.message}</p>}
    </VStack>
  </Field>
}

// The field's label and control share a row. Detached validation spans both columns.
const inlineField = 'grid! min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-2 [&>:nth-child(n+3)]:col-span-full'
