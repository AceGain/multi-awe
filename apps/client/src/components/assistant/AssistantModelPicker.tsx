import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@astryxdesign/core/Button'
import { CommandPalette } from '@astryxdesign/core/CommandPalette'
import CommandSearchInput from '../CommandSearchInput'
import { Field } from '@astryxdesign/core/Field'
import { TextInput } from '@astryxdesign/core/TextInput'
import { createCommandSource } from '@/lib/command-search'
import { notify } from '@/services/notifications'
import { useAssistantStore, type AssistantCatalogModel, type AssistantProfile } from '@/stores/assistant'
import { translate as t, useTranslate } from '@/i18n'

type Props = {
  provider: string
  baseUrl?: string
  api?: AssistantProfile['api']
  apiKey: string
  modelId: string
  defaultAddress?: string
  previousConnection: boolean
  autoFetch: boolean
  disabled: boolean
  error?: string
  onChange: (model: string) => void
}

export const providerPattern = /^[a-z0-9][a-z0-9-]*$/i

function catalogInputError(provider: string, baseUrl?: string, defaultAddress?: string) {
  if (!providerPattern.test(provider)) return t('model.providerRequired')
  if (!baseUrl) return defaultAddress ? '' : t('model.endpointRequired')
  try {
    const url = new URL(baseUrl)
    if (url.username || url.password) return t('model.keyRequired')
    if (!['http:', 'https:'].includes(url.protocol)) return t('model.endpointProtocol')
    return ''
  } catch { return t('model.endpointInvalid') }
}

export default function AssistantModelPicker({ provider, baseUrl, api, apiKey, modelId, defaultAddress,
  previousConnection, autoFetch, disabled, error, onChange }: Props) {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const id = useId()
  const [models, setModels] = useState<AssistantCatalogModel[]>([])
  const [loading, setLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [manual, setManual] = useState(false)
  const request = useRef<AbortController | null>(null)
  const openOnSuccess = useRef(false)
  const profileId = assistant.savedProfile?.id
  const configured = assistant.model?.configured
  const inputError = catalogInputError(provider, baseUrl, defaultAddress)
  const label = models.find(item => item.id === modelId)?.label ?? modelId
  const source = useMemo(() => createCommandSource(models.map(entry => ({ ...entry, label: entry.label ?? entry.id })),
    { keywords: entry => [entry.id] }), [models])
  const status = error ? { type: 'error' as const, message: error } : undefined

  useEffect(() => {
    setModels([])
    setCatalogError('')
    setLoading(false)
    setChoosing(false)
    return () => {
      request.current?.abort()
      request.current = null
      openOnSuccess.current = false
    }
  }, [provider, baseUrl, api, apiKey, profileId])

  async function fetchModels(open: boolean) {
    if (disabled) return
    if (request.current) {
      if (open) openOnSuccess.current = true
      return
    }
    function fail(message: string) {
      setCatalogError(message)
      if (openOnSuccess.current) notify.error(t('model.listFailedTitle'), { description: message })
    }
    openOnSuccess.current = open
    if (inputError) { fail(inputError); return }
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setCatalogError('')
    try {
      const result = await assistant.listModels({ id: profileId, provider, baseUrl, api }, apiKey || undefined, controller.signal)
      if (controller.signal.aborted) return
      setModels(result)
      if (!result.length) fail(t('model.noReturnedModels'))
      else if (openOnSuccess.current) { setManual(false); setChoosing(true) }
    } catch (cause) {
      if (controller.signal.aborted) return
      setModels([])
      fail(cause instanceof Error ? cause.message : t('model.listFailed'))
    } finally {
      if (request.current === controller) {
        request.current = null
        openOnSuccess.current = false
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!autoFetch || disabled || inputError || loading || models.length || catalogError ||
      !(previousConnection || baseUrl || apiKey || configured)) return
    const timer = setTimeout(() => { void fetchModels(false) }, 150)
    return () => clearTimeout(timer)
  }, [autoFetch, disabled, inputError, loading, models.length, catalogError, previousConnection, configured, provider, baseUrl, apiKey, api, profileId])

  const modelInput = (
    <TextInput id={id} label={t('assistant.defaultModel')} isLabelHidden value={modelId} {...{ maxLength: 240 }}
      isDisabled={disabled} placeholder={t('model.enterId')} status={status} width="100%" onChange={onChange} />
  )
  return (
    <div className="min-w-0">
      <Field label={t('assistant.defaultModel')} inputID={id} status={models.length && !manual ? status : undefined}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-[min(9rem,100%)] flex-1">
            {models.length && !manual ? <Button id={id} label={label || t('model.selectDefault')} width="100%"
              endContent={<ChevronDown size={14} />} isDisabled={disabled} aria-haspopup="dialog"
              aria-expanded={choosing} aria-invalid={status ? true : undefined}
              aria-describedby={status ? id + '-status' : undefined} onClick={() => setChoosing(true)} /> : modelInput}
          </div>
          {!!models.length && <Button variant="ghost" label={manual ? t('model.useList') : t('model.manualInput')} isDisabled={disabled} onClick={() => setManual(!manual)} />}
          <Button label={loading ? t('model.fetching') : models.length ? t('model.refresh') : t('model.fetch')} aria-busy={loading}
            icon={loading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            isDisabled={disabled} onClick={() => fetchModels(true)} />
        </div>
      </Field>
      {catalogError ? <p className="mt-1 text-sm text-muted-foreground" role="status">{catalogError}</p> : models.length ?
        <p className="mt-1 break-all text-sm text-muted-foreground" role="status">{t('model.returnedCount', { count: models.length })}{!manual && label !== modelId ? ' · ' + modelId : ''}</p> :
        provider && !defaultAddress && !baseUrl && <p className="mt-1 text-sm text-muted-foreground">{t('model.fetchHelp')}</p>}
      <CommandPalette isOpen={choosing} label={t('model.selectDefault')} aria-description={t('model.searchProviderModels')}
        onOpenChange={setChoosing} searchSource={source}
        input={<CommandSearchInput placeholder={t('model.searchPlaceholder')} label={t('model.search')} />} emptySearchText={t('assistant.noMatchingModels')}
        onValueChange={value => { onChange(value); setChoosing(false); setManual(false) }}
        renderItem={item => <div className="flex min-w-0 flex-col"><span className="truncate">{item.label}</span>
          {item.label !== item.id && <span className="truncate text-xs text-muted-foreground">{item.id}</span>}</div>}
      />
    </div>
  )
}
