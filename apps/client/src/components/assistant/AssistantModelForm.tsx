import { useEffect, useRef, useState, useId, type FormEvent, type Ref } from 'react'
import { supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { Check, Plug } from 'lucide-react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Field } from '@astryxdesign/core/Field'
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useAssistantStore, type AssistantModelSettings, type AssistantProfile } from '@/stores/assistant'
import AssistantModelPicker, { providerPattern } from './AssistantModelPicker'

type Protocol = NonNullable<AssistantProfile['api']>
type Draft = Omit<AssistantProfile, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'baseUrl' | 'timeoutMs'> & {
  baseUrl: string
  apiKey: string
  timeoutSeconds?: number
}

const protocols: { value: Protocol; label: string }[] = [
  { value: 'chat', label: 'Chat Completions' },
  { value: 'responses', label: 'Responses' },
  { value: 'anthropic-messages', label: 'Messages' },
]
const reasoningOptions = [
  { value: 'default', label: '默认' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
] as const
const runtimeFields = [
  { name: 'timeoutSeconds', label: '请求超时（秒）', placeholder: '服务默认', min: 1, max: 600, step: 0.001 },
  { name: 'maxRetries', label: '失败重试次数', placeholder: 'SDK 默认', min: 0, max: 10, step: 1 },
  { name: 'maxSteps', label: '最大工具步骤', placeholder: '服务默认', min: 1, max: 50, step: 1 },
] as const
const legacyFields = [
  { name: 'temperature', label: 'Temperature' },
  { name: 'topP', label: 'Top P' },
  { name: 'topK', label: 'Top K' },
  { name: 'presencePenalty', label: 'Presence Penalty' },
  { name: 'frequencyPenalty', label: 'Frequency Penalty' },
  { name: 'stopSequences', label: '停止序列' },
  { name: 'seed', label: '随机种子' },
] as const

function makeDraft(profile?: AssistantProfile): Draft {
  return {
    provider: profile?.provider ?? '',
    modelId: profile?.modelId ?? '',
    api: profile?.api,
    baseUrl: profile?.baseUrl ?? '',
    apiKey: '',
    reasoningEffort: profile?.reasoningEffort,
    maxOutputTokens: profile?.maxOutputTokens,
    temperature: profile?.temperature,
    topP: profile?.topP,
    topK: profile?.topK,
    presencePenalty: profile?.presencePenalty,
    frequencyPenalty: profile?.frequencyPenalty,
    stopSequences: profile?.stopSequences?.length ? [...profile.stopSequences] : undefined,
    seed: profile?.seed,
    maxRetries: profile?.maxRetries,
    maxSteps: profile?.maxSteps,
    timeoutSeconds: profile?.timeoutMs === undefined ? undefined : profile.timeoutMs / 1000,
  }
}

function connection(draft: Draft) {
  return {
    provider: draft.provider.trim().toLowerCase(),
    modelId: draft.modelId.trim(),
    baseUrl: draft.baseUrl.trim().replace(/\/+$/, '') || undefined,
    api: draft.api,
  }
}

function toProfile(draft: Draft, savedProfile?: AssistantProfile): AssistantProfile {
  const { apiKey, timeoutSeconds, ...values } = draft
  const endpoint = connection(draft)
  return {
    ...values,
    ...endpoint,
    id: savedProfile?.id ?? crypto.randomUUID(),
    name: (endpoint.provider + '/' + endpoint.modelId).slice(0, 128),
    reasoningEffort: supportsAssistantReasoning(endpoint) ? draft.reasoningEffort : undefined,
    timeoutMs: timeoutSeconds === undefined ? undefined : Math.round(timeoutSeconds * 1000),
    createdAt: savedProfile?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  }
}

type Props = { settings: AssistantModelSettings; providerInputRef?: Ref<HTMLInputElement> }
type NumericName = 'maxOutputTokens' | typeof runtimeFields[number]['name']
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*)*$/

export default function AssistantModelForm({ settings, providerInputRef }: Props) {
  const assistant = useAssistantStore()
  const id = useId()
  const [draft, setDraft] = useState(makeDraft)
  const [ready, setReady] = useState(false)
  const [operation, setOperation] = useState<'save' | 'test'>()
  const pending = useRef(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [autoFetchModels, setAutoFetchModels] = useState(false)
  const loadId = useRef(0)
  const disabled = !!operation || !ready || !!assistant.profilesError || assistant.busy
  const endpoint = connection(draft)
  const defaultAddress = endpoint.provider === 'openai' ? 'https://api.openai.com/v1'
    : endpoint.provider === 'anthropic' ? 'https://api.anthropic.com/v1' : undefined
  const previousConnection = !!assistant.savedProfile && endpoint.provider === assistant.savedProfile.provider &&
    endpoint.baseUrl === assistant.savedProfile.baseUrl
  const legacySettings = legacyFields.filter(({ name }) => draft[name] !== undefined)
  const providerError = !providerPattern.test(draft.provider.trim()) ? '请填写由字母、数字和连字符组成的供应商名称。' : undefined
  const modelError = !modelPattern.test(draft.modelId.trim()) ? '请输入供应商提供的模型 ID。' : undefined

  async function loadConfiguration() {
    const request = ++loadId.current
    setReady(false)
    await assistant.loadProfiles()
    if (loadId.current !== request) return
    if (assistant.savedProfile) setDraft(makeDraft(assistant.savedProfile))
    else if (settings.model) {
      const [provider, ...model] = settings.model.split('/')
      setDraft(makeDraft({ ...settings, id: '', name: settings.profileName ?? '',
        provider: settings.providerId || provider || '', modelId: settings.modelId || model.join('/') }))
    }
    setSubmitted(false)
    setReady(true)
  }
  useEffect(() => { void loadConfiguration(); return () => { loadId.current++ } }, [])
  function update<K extends keyof Draft>(name: K, value: Draft[K]) {
    setDraft(current => ({ ...current, [name]: value }))
    setNotice('')
  }
  function changeProvider(value: string) {
    const clearKey = !draft.baseUrl.trim() && defaultAddress && value.trim().toLowerCase() !== endpoint.provider
    setDraft(current => ({ ...current, provider: value, apiKey: clearKey ? '' : current.apiKey }))
    setNotice('')
  }
  function clearLegacy() {
    setDraft(current => {
      const next = { ...current }
      for (const { name } of legacyFields) delete next[name]
      return next
    })
    setNotice('')
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    const action = submitter instanceof HTMLButtonElement && submitter.value === 'test' ? 'test' : 'save'
    if (disabled || pending.current) return
    setSubmitted(true)
    if (providerError || modelError) return
    pending.current = true
    setOperation(action)
    setNotice('')
    setFailure('')
    try {
      const profile = toProfile(draft, assistant.savedProfile)
      const key = draft.apiKey.trim() || undefined
      if (action === 'test') {
        await assistant.testProfile(profile, key)
        setNotice('连接验证通过')
      } else {
        const saved = await assistant.saveAndActivateProfile(profile, key)
        setDraft(makeDraft(saved))
        setSubmitted(false)
        setAutoFetchModels(false)
        setNotice('配置已保存并启用')
      }
    } catch (cause) { setFailure(cause instanceof Error ? cause.message : '供应商请求失败。') }
    finally { pending.current = false; setOperation(undefined) }
  }
  // Native number inputs retain the browser's empty, range and step validation on submission.
  function numeric(name: NumericName, label: string, placeholder: string, min: number, max: number, step: number) {
    return <Field key={name} label={label} inputID={id + name}>
      <input id={id + name} type="number" min={min} max={max} step={step} placeholder={placeholder}
        className="h-8 w-full rounded-md border border-(--color-border-emphasized) bg-(--color-background-surface) px-2 text-sm"
        disabled={disabled} value={draft[name] ?? ''}
        onChange={event => update(name, event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber)} />
    </Field>
  }
  if (assistant.profilesLoading || !ready && !assistant.profilesError) return <p role="status">正在读取配置…</p>
  if (assistant.profilesError) return <Banner collapsible={false} status="error" title="无法读取供应商配置" description={assistant.profilesError}>
    <Button size="sm" label="重新读取" onClick={loadConfiguration} />
  </Banner>

  return <form className="grid min-w-0 gap-4" onSubmit={submit}>
    <div className="grid min-w-0 gap-4"
      onFocus={() => setAutoFetchModels(false)}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setAutoFetchModels(true) }}>
      <TextInput ref={providerInputRef} width="100%" label="供应商名称" value={draft.provider} placeholder="例如 openai" {...{ maxLength: 128 }}
        isDisabled={disabled} onChange={changeProvider}
        status={submitted && providerError ? { type: 'error', message: providerError } : undefined} />
      <TextInput width="100%" label="API 地址" type="url" value={draft.baseUrl} {...{ maxLength: 2048 }}
        placeholder={defaultAddress ?? 'https://api.example.com/v1'} labelTooltip={defaultAddress ? '留空使用供应商默认地址。' : undefined}
        isDisabled={disabled} onChange={value => update('baseUrl', value)} />
      <RadioList label="接口格式" value={draft.api ?? 'default'} orientation="horizontal" controlClassName="flex-wrap" size="sm"
        isDisabled={disabled} onChange={value => update('api', protocols.find(option => option.value === value)?.value)}>
        <RadioListItem value="default" label="供应商默认" />
        {protocols.map(option => <RadioListItem key={option.value} {...option} />)}
      </RadioList>
      <TextInput width="100%" label="API 密钥" type="password" autoComplete="new-password" value={draft.apiKey} {...{ maxLength: 8192 }}
        placeholder={previousConnection ? '留空以保留现有凭据' : '输入供应商 API 密钥'}
        labelTooltip={previousConnection ? undefined : '使用环境变量或无需认证的本地服务时可留空。'}
        isDisabled={disabled} onChange={value => update('apiKey', value)} />
    </div>
    <div className="grid gap-4 @min-[35rem]/settings:grid-cols-[minmax(0,1fr)_9rem]">
      <AssistantModelPicker {...endpoint} apiKey={draft.apiKey.trim()} defaultAddress={defaultAddress}
        previousConnection={previousConnection} autoFetch={autoFetchModels} modelId={draft.modelId} disabled={disabled}
        error={submitted ? modelError : undefined} onChange={value => update('modelId', value)} />
      {numeric('maxOutputTokens', '输出 Token 上限', '模型默认', 1, 200000, 1)}
    </div>
    {supportsAssistantReasoning(endpoint) && <Field label="推理强度" inputID={id + 'effort'} isGroupLabel
      description="较高的强度通常需要更长的响应时间和更多 Token。">
      <SegmentedControl label="推理强度" id={id + 'effort'} value={draft.reasoningEffort ?? 'default'} isDisabled={disabled}
        onChange={value => { if (value === 'default' || value === 'low' || value === 'medium' || value === 'high') update('reasoningEffort', value === 'default' ? undefined : value) }}>
        {reasoningOptions.map(option => <SegmentedControlItem key={option.value} {...option} />)}
      </SegmentedControl>
    </Field>}
    <div className="grid gap-4 @min-[32rem]/settings:grid-cols-3">
      {runtimeFields.map(({ name, label, placeholder, min, max, step }) => numeric(name, label, placeholder, min, max, step))}
    </div>
    {!!legacySettings.length && <Banner collapsible={false} status="info" title="已有兼容参数" description="这些选项来自已保存的配置。模型拒绝时，可清除后重新测试。">
      <dl className="flex flex-wrap gap-x-4 gap-y-1">
        {legacySettings.map(({ name, label }) => <div key={name} className="flex gap-1">
          <dt>{label}</dt><dd className="break-all font-mono">{Array.isArray(draft[name]) ? JSON.stringify(draft[name]) : String(draft[name])}</dd>
        </div>)}
      </dl>
      <Button size="sm" label="清除兼容参数" isDisabled={disabled} onClick={clearLegacy} />
    </Banner>}
    {failure && <Banner collapsible={false} status="error" title="操作未完成" description={failure} />}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {notice && <p className="mr-auto flex items-center gap-1 text-sm text-success" role="status"><Check size={14} />{notice}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="submit" size="sm" variant="primary" className="order-last" label={operation === 'save' ? '正在保存…' : '保存并启用'} isDisabled={disabled} />
        <Button type="submit" size="sm" value="test" label={operation === 'test' ? '正在测试…' : '测试连接'} icon={<Plug size={14} />} isDisabled={disabled} />
      </div>
    </div>
  </form>
}
