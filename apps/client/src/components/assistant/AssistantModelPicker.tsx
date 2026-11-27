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

type Props = {
  provider: string
  baseUrl?: string
  api?: AssistantProfile['api']
  apiKey: string
  modelId: string
  defaultAddress?: string
  previousConnection: boolean
  connectionFocused: boolean
  disabled: boolean
  error?: string
  onChange: (model: string) => void
}

export const providerPattern = /^[a-z0-9][a-z0-9-]*$/i

function catalogInputError(provider: string, baseUrl?: string, defaultAddress?: string) {
  if (!providerPattern.test(provider)) return '请填写有效的供应商名称。'
  if (!baseUrl) return defaultAddress ? '' : '请先填写供应商的 API 地址。'
  try {
    const url = new URL(baseUrl)
    if (url.username || url.password) return '请在 API 密钥字段填写凭据。'
    if (!['http:', 'https:'].includes(url.protocol)) return 'API 地址必须以 http:// 或 https:// 开头。'
    return ''
  } catch { return '请输入完整的 API 地址，例如 https://api.example.com/v1。' }
}

export default function AssistantModelPicker({ provider, baseUrl, api, apiKey, modelId, defaultAddress,
  previousConnection, connectionFocused, disabled, error, onChange }: Props) {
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
      if (openOnSuccess.current) notify.error('获取模型失败', { description: message })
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
      if (!result.length) fail('供应商没有返回模型。')
      else if (openOnSuccess.current) { setManual(false); setChoosing(true) }
    } catch (cause) {
      if (controller.signal.aborted) return
      setModels([])
      fail(cause instanceof Error ? cause.message : '无法获取模型列表。')
    } finally {
      if (request.current === controller) {
        request.current = null
        openOnSuccess.current = false
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    if (connectionFocused || disabled || inputError || loading || models.length || catalogError ||
      !(previousConnection || baseUrl || apiKey || configured)) return
    const timer = setTimeout(() => { void fetchModels(false) }, 150)
    return () => clearTimeout(timer)
  }, [connectionFocused, disabled, inputError, loading, models.length, catalogError, previousConnection, configured, provider, baseUrl, apiKey, api, profileId])

  const modelInput = (
    <TextInput id={id} label="默认模型" isLabelHidden value={modelId} {...{ maxLength: 240 }}
      isDisabled={disabled} placeholder="输入模型 ID" status={status} width="100%" onChange={onChange} />
  )
  return (
    <div className="min-w-0">
      <Field label="默认模型" inputID={id} status={models.length && !manual ? status : undefined}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-[min(9rem,100%)] flex-1">
            {models.length && !manual ? <Button id={id} label={label || '选择默认模型'} width="100%"
              endContent={<ChevronDown size={14} />} isDisabled={disabled} aria-haspopup="dialog"
              aria-expanded={choosing} aria-invalid={status ? true : undefined}
              aria-describedby={status ? id + '-status' : undefined} onClick={() => setChoosing(true)} /> : modelInput}
          </div>
          {!!models.length && <Button variant="ghost" label={manual ? '使用列表' : '手动输入'} isDisabled={disabled} onClick={() => setManual(!manual)} />}
          <Button label={loading ? '正在获取…' : models.length ? '刷新模型' : '获取模型'} aria-busy={loading}
            icon={loading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            isDisabled={disabled} onClick={() => fetchModels(true)} />
        </div>
      </Field>
      {catalogError ? <p className="mt-1 text-sm text-muted-foreground" role="status">{catalogError}</p> : models.length ?
        <p className="mt-1 break-all text-sm text-muted-foreground" role="status">已获取 {models.length} 个模型{!manual && label !== modelId ? ' · ' + modelId : ''}</p> :
        provider && !defaultAddress && !baseUrl && <p className="mt-1 text-sm text-muted-foreground">填写 API 地址后可获取模型列表。</p>}
      <CommandPalette isOpen={choosing} label="选择默认模型" aria-description="搜索供应商返回的模型。"
        onOpenChange={setChoosing} searchSource={source}
        input={<CommandSearchInput placeholder="搜索模型…" label="搜索模型" />} emptySearchText="没有匹配的模型"
        onValueChange={value => { onChange(value); setChoosing(false); setManual(false) }}
        renderItem={item => <div className="flex min-w-0 flex-col"><span className="truncate">{item.label}</span>
          {item.label !== item.id && <span className="truncate text-xs text-muted-foreground">{item.id}</span>}</div>}
      />
    </div>
  )
}
