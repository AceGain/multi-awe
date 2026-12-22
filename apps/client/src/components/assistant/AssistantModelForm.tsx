import { useEffect, useRef, useState, useId, type FormEvent } from 'react'
import { supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { Check, ChevronRight, Cpu, Plug } from 'lucide-react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Field } from '@astryxdesign/core/Field'
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useAssistantStore, type AssistantProfile } from '@/stores/assistant'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { SettingsDisclosure } from '../SettingsRow'
import { FieldHelp } from '../FormFields'
import AssistantModelPicker, { providerPattern } from './AssistantModelPicker'
import { useSettingsDraft } from '@/app/settings/SettingsDrafts'
import { useTranslate } from '@/i18n'

type Protocol = NonNullable<AssistantProfile['api']>
type Draft = Omit<AssistantProfile, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'baseUrl' | 'timeoutMs' | 'api'> & {
  baseUrl: string
  api: Protocol
  apiKey: string
  timeoutSeconds?: number
}

const protocols: { value: Protocol; label: string }[] = [
  { value: 'responses', label: 'Responses' },
  { value: 'chat', label: 'Chat Completions' },
  { value: 'anthropic-messages', label: 'Messages' },
]
const reasoningOptions = [
  { value: 'default', label: 'model.defaultEffort' },
  { value: 'low', label: 'model.low' },
  { value: 'medium', label: 'model.medium' },
  { value: 'high', label: 'model.high' },
] as const
const runtimeFields = [
  { name: 'timeoutSeconds', label: 'model.timeout', placeholder: 'model.serviceDefault', min: 1, max: 600, step: 0.001 },
  { name: 'maxRetries', label: 'model.maxRetries', placeholder: 'model.sdkDefault', min: 0, max: 10, step: 1 },
  { name: 'maxSteps', label: 'model.maxSteps', placeholder: 'model.serviceDefault', min: 1, max: 50, step: 1 },
] as const
const legacyFields = [
  { name: 'temperature', label: 'model.temperature' },
  { name: 'topP', label: 'model.topP' },
  { name: 'topK', label: 'model.topK' },
  { name: 'presencePenalty', label: 'model.presencePenalty' },
  { name: 'frequencyPenalty', label: 'model.frequencyPenalty' },
  { name: 'stopSequences', label: 'model.stopSequences' },
  { name: 'seed', label: 'model.seed' },
] as const

function makeDraft(profile?: AssistantProfile, initialModel = ''): Draft {
  const [initialProvider, ...initialModelId] = initialModel.split('/')
  const provider = profile?.provider ?? initialProvider
  // A saved profile with no protocol used the provider or endpoint's previous implicit format.
  const api = profile?.api ?? (profile?.baseUrl ? 'chat' : provider === 'anthropic' ? 'anthropic-messages' : 'responses')
  return {
    provider,
    modelId: profile?.modelId ?? initialModelId.join('/'),
    api,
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

type NumericName = 'maxOutputTokens' | typeof runtimeFields[number]['name']
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*)*$/

export default function AssistantModelForm() {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const id = useId()
  const [draft, setDraft] = useState(makeDraft)
  const [baseline, setBaseline] = useState(makeDraft)
  const [ready, setReady] = useState(false)
  const [operation, setOperation] = useState<'save' | 'test'>()
  const pending = useRef(false)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const loadId = useRef(0)
  const disabled = !!operation || !ready || assistant.profilesSaving || assistant.busy
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  useSettingsDraft(dirty, !!operation)
  function accept(value: Draft) {
    setDraft(value)
    setBaseline(value)
  }
  const endpoint = connection(draft)
  const defaultAddress = endpoint.provider === 'openai' ? 'https://api.openai.com/v1'
    : endpoint.provider === 'anthropic' ? 'https://api.anthropic.com/v1' : undefined
  const previousConnection = !!assistant.savedProfile && endpoint.provider === assistant.savedProfile.provider &&
    endpoint.baseUrl === assistant.savedProfile.baseUrl
  const legacySettings = legacyFields.filter(({ name }) => draft[name] !== undefined)
  const providerError = !providerPattern.test(draft.provider.trim()) ? t('model.invalidProvider') : undefined
  const modelError = !modelPattern.test(draft.modelId.trim()) ? t('model.missingModel') : undefined

  async function loadConfiguration() {
    const request = ++loadId.current
    setReady(false)
    await assistant.loadProfiles()
    if (loadId.current !== request) return
    accept(makeDraft(assistant.savedProfile, assistant.initialModel))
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
        setNotice(t('model.verified'))
      } else {
        const saved = await assistant.saveModelProfile(profile, key)
        accept(makeDraft(saved))
        setSubmitted(false)
        setNotice(t('model.saved'))
      }
    } catch (cause) { setFailure(cause instanceof Error ? cause.message : t('model.requestFailed')) }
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
  if (!ready) return <Text role="status">{t('model.reading')}</Text>
  if (assistant.profilesError) return <Banner collapsible={false} status="error" title={t('model.loadFailed')} description={assistant.profilesError}>
    <Button size="sm" label={t('settings.reload')} onClick={loadConfiguration} />
  </Banner>

  return <SettingsDisclosure icon={<Cpu size={18} />} label={t('settings.providers')}
    description={assistant.savedProfile?.name || t('settings.providerHint')} defaultOpen={!assistant.savedProfile}
    status={dirty && <Text type="supporting" color="secondary">{t('settings.unsaved')}</Text>}>
    <form className="grid min-w-0 grid-cols-1 gap-3" onSubmit={submit}>
      <VStack as="section" data-setting="provider" aria-label={t('settings.provider')} gap={3}>
        {assistant.busy && <Text role="status">{t('assistantSettings.finishChatFirst')}</Text>}
        <div className="grid min-w-0 grid-cols-1 gap-3 @min-[34rem]/settings:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <TextInput width="100%" label={t('model.providerName')} value={draft.provider} placeholder={t('model.providerPlaceholder')} {...{ maxLength: 128 }}
            isDisabled={disabled} onChange={changeProvider}
            status={submitted && providerError ? { type: 'error', message: providerError } : undefined} />
          <TextInput width="100%" label={t('model.apiEndpoint')} type="url" value={draft.baseUrl} {...{ maxLength: 2048 }}
            placeholder={defaultAddress ?? 'https://api.example.com/v1'} labelTooltip={defaultAddress ? t('model.endpointHelp') : undefined}
            isDisabled={disabled} onChange={value => update('baseUrl', value)} />
        </div>
        <RadioList label={t('model.protocol')} value={draft.api} orientation="horizontal" controlClassName="flex-wrap" size="sm"
          isDisabled={disabled} onChange={value => {
            const protocol = protocols.find(option => option.value === value)
            if (protocol) update('api', protocol.value)
          }}>
          {protocols.map(option => <RadioListItem key={option.value} {...option} />)}
        </RadioList>
        <TextInput width="100%" label={t('model.apiKey')} type="password" autoComplete="new-password" value={draft.apiKey} {...{ maxLength: 8192 }}
          placeholder={previousConnection ? t('model.keepKey') : t('model.enterKey')}
          labelTooltip={previousConnection ? undefined : t('model.apiKeyHelp')}
          isDisabled={disabled} onChange={value => update('apiKey', value)} />
      </VStack>
      <VStack as="section" data-setting="model" aria-label={t('settings.model')} gap={3}>
        <div className="grid min-w-0 grid-cols-1 gap-3 @min-[35rem]/settings:grid-cols-[minmax(0,1fr)_10rem]">
          <AssistantModelPicker {...endpoint} apiKey={draft.apiKey.trim()} defaultAddress={defaultAddress}
            modelId={draft.modelId} disabled={disabled} error={submitted ? modelError : undefined} onChange={value => update('modelId', value)} />
          {numeric('maxOutputTokens', t('model.maxOutputTokens'), t('model.modelDefault'), 1, 200000, 1)}
        </div>
        {supportsAssistantReasoning(endpoint) && <Field label={t('assistant.reasoningEffort')} inputID={id + 'effort'} isGroupLabel statusVariant="detached">
          <VStack className="scrollable-settings max-w-full" isScrollable>
            <SegmentedControl label={t('assistant.reasoningEffort')} id={id + 'effort'} aria-describedby={id + 'effort-help'} value={draft.reasoningEffort ?? 'default'} isDisabled={disabled}
              onChange={value => { if (value === 'default' || value === 'low' || value === 'medium' || value === 'high') update('reasoningEffort', value === 'default' ? undefined : value) }}>
              {reasoningOptions.map(({ value, label }) => <SegmentedControlItem key={value} value={value} label={t(label)} />)}
            </SegmentedControl>
          </VStack>
          <FieldHelp id={id + 'effort-help'}>{t('model.reasoningHelp')}</FieldHelp>
        </Field>}
        <details open={runtimeFields.some(field => baseline[field.name] !== undefined)} className="group/advanced"
          onInvalidCapture={event => { event.currentTarget.open = true }}>
          <summary className="flex cursor-pointer list-none items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ChevronRight size={14} className="group-open/advanced:rotate-90" aria-hidden="true" />
            {t('settings.runtime')}
          </summary>
          <div data-setting="runtime" className="mt-3 grid grid-cols-1 gap-3 @min-[32rem]/settings:grid-cols-3">
            {runtimeFields.map(({ name, label, placeholder, min, max, step }) => numeric(name, t(label), t(placeholder), min, max, step))}
          </div>
        </details>
        {!!legacySettings.length && <Banner collapsible={false} status="info" title={t('model.compatibility')} description={t('model.compatibilityHelp')}>
          <dl className="flex flex-wrap gap-x-4 gap-y-1">
            {legacySettings.map(({ name, label }) => <div key={name} className="flex gap-1">
              <dt>{t(label)}</dt><dd className="break-all font-mono">{Array.isArray(draft[name]) ? JSON.stringify(draft[name]) : String(draft[name])}</dd>
            </div>)}
          </dl>
          <Button size="sm" label={t('model.clearCompatibility')} isDisabled={disabled} onClick={clearLegacy} />
        </Banner>}
        {failure && <Banner collapsible={false} status="error" title={t('common.operationFailed')} description={failure} />}
        <HStack align="center" justify="end" wrap="wrap" gap={2}>
          {notice && <p className="mr-auto flex items-center gap-1 text-sm text-success" role="status"><Check size={14} />{notice}</p>}
          <HStack wrap="wrap" justify="end" gap={2}>
            {dirty && <Button size="sm" label={t('settings.undo')} isDisabled={disabled} onClick={() => {
              setDraft(baseline)
              setSubmitted(false)
              setFailure('')
              setNotice('')
            }} />}
            <Button type="submit" size="sm" variant="primary" className="order-last" label={operation === 'save' ? t('model.saving') : t('model.save')} isDisabled={disabled} />
            <Button type="submit" size="sm" value="test" label={operation === 'test' ? t('model.testing') : t('model.test')} icon={<Plug size={14} />} isDisabled={disabled} />
          </HStack>
        </HStack>
      </VStack>
    </form>
  </SettingsDisclosure>
}
