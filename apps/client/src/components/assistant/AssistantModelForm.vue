<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { CheckIcon, ChevronDownIcon, LoaderCircleIcon, PlugIcon, RefreshCwIcon } from '@lucide/vue'
import { supportsAssistantReasoning } from '@multi-awe/shared/assistant'
import { useForm } from '@tanstack/vue-form'
import { toast } from 'vue-sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent, CardFooter } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useAssistantStore, type AssistantCatalogModel, type AssistantModelSettings, type AssistantProfile } from '@/stores/assistant'

type Protocol = NonNullable<AssistantProfile['api']>
type Draft = Omit<AssistantProfile, 'id' | 'name' | 'createdAt' | 'updatedAt' | 'baseUrl' | 'timeoutMs'> & {
  baseUrl: string
  apiKey: string
  timeoutSeconds?: number
}

const { settings } = defineProps<{ settings: AssistantModelSettings }>()
const emit = defineEmits<{ busy: [value: boolean]; close: [] }>()
const assistant = useAssistantStore()
const formId = useId()
const operation = ref<'test' | 'save'>()
const submitting = ref<'test' | 'save'>('save')
const failure = ref('')
const testPassed = ref(false)
const ready = ref(false)
const disabled = computed(() => !!operation.value || !ready.value || !!assistant.profilesError)
const models = ref<AssistantCatalogModel[]>([])
const modelsLoading = ref(false)
const modelsError = ref('')
const choosingModel = ref(false)
const manualModel = ref(false)
const editingConnection = ref(false)
let pendingCatalog: ReturnType<typeof setTimeout> | undefined
let catalogRequest: AbortController | undefined
let openCatalogOnSuccess = false
const providerNamePattern = /^[a-z0-9][a-z0-9-]*$/i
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

function toProfile(draft: Draft): AssistantProfile {
  const { apiKey, timeoutSeconds, ...values } = draft
  const endpoint = connection(draft)
  return {
    ...values,
    ...endpoint,
    id: assistant.savedProfile?.id ?? crypto.randomUUID(),
    name: (endpoint.provider + '/' + endpoint.modelId).slice(0, 128),
    reasoningEffort: supportsAssistantReasoning(endpoint) ? draft.reasoningEffort : undefined,
    timeoutMs: timeoutSeconds === undefined ? undefined : Math.round(timeoutSeconds * 1000),
    createdAt: assistant.savedProfile?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  }
}

const form = useForm({
  defaultValues: makeDraft(),
  onSubmit: async ({ value }) => {
    if (disabled.value) return
    const action = submitting.value
    operation.value = action
    emit('busy', true)
    failure.value = ''
    testPassed.value = false
    try {
      const profile = toProfile(value)
      const key = value.apiKey.trim() || undefined
      if (action === 'test') {
        await assistant.testProfile(profile, key)
        testPassed.value = true
      } else {
        const saved = await assistant.saveAndActivateProfile(profile, key)
        form.reset(makeDraft(saved))
        toast.success('配置已保存并启用')
        emit('close')
      }
    } catch (error) {
      failure.value = error instanceof Error ? error.message : '供应商请求失败。'
    } finally {
      operation.value = undefined
      emit('busy', false)
    }
  },
})
const draft = form.useStore(state => state.values)
watch(draft, () => { testPassed.value = false })
const reasoningSupported = computed(() => supportsAssistantReasoning(connection(draft.value)))
const providerName = computed(() => connection(draft.value).provider)
const previousConnection = computed(() => assistant.savedProfile && providerName.value === assistant.savedProfile.provider &&
  connection(draft.value).baseUrl === assistant.savedProfile.baseUrl)
const defaultAddress = computed(() => providerName.value === 'openai' ? 'https://api.openai.com/v1'
  : providerName.value === 'anthropic' ? 'https://api.anthropic.com/v1' : undefined)
const selectedModelLabel = computed(() => models.value.find(item => item.id === draft.value.modelId)?.label ?? draft.value.modelId)
const catalogInputError = computed(() => {
  const { provider, baseUrl } = connection(draft.value)
  if (!providerNamePattern.test(provider)) return '请填写有效的供应商名称。'
  if (!baseUrl) return defaultAddress.value ? '' : '请先填写供应商的 API 地址。'
  try {
    const url = new URL(baseUrl)
    if (url.username || url.password) return '请在 API 密钥字段填写凭据。'
    if (!['http:', 'https:'].includes(url.protocol)) return 'API 地址必须以 http:// 或 https:// 开头。'
    return ''
  } catch {
    return '请输入完整的 API 地址，例如 https://api.example.com/v1。'
  }
})
const legacySettings = computed(() => legacyFields.filter(({ name }) => draft.value[name] !== undefined))
const clearLegacySettings = () => {
  for (const { name } of legacyFields) form.setFieldValue(name, undefined)
}

function updateProvider(value: string | number) {
  const name = String(value)
  if (!draft.value.baseUrl.trim() && defaultAddress.value && name.trim().toLowerCase() !== providerName.value) {
    form.setFieldValue('apiKey', '')
  }
  form.setFieldValue('provider', name)
}

function updateProtocol(value: unknown) {
  const option = protocols.find(protocol => protocol.value === value)
  if (option) form.setFieldValue('api', option.value)
}

function updateReasoning(value: unknown) {
  if (value === 'default') form.setFieldValue('reasoningEffort', undefined)
  if (value === 'low' || value === 'medium' || value === 'high') form.setFieldValue('reasoningEffort', value)
}

async function submit(event: SubmitEvent) {
  if (disabled.value) return
  submitting.value = event.submitter instanceof HTMLButtonElement && event.submitter.value === 'test' ? 'test' : 'save'
  await form.handleSubmit()
}

function cancelCatalog() {
  clearTimeout(pendingCatalog)
  catalogRequest?.abort()
  catalogRequest = undefined
  openCatalogOnSuccess = false
}

async function fetchModels(openPicker = false) {
  if (catalogRequest && openPicker) {
    openCatalogOnSuccess = true
    return
  }
  cancelCatalog()
  if (disabled.value) return
  if (catalogInputError.value) {
    if (openPicker) reportCatalogFailure(catalogInputError.value, true)
    return
  }
  const request = new AbortController()
  catalogRequest = request
  openCatalogOnSuccess = openPicker
  modelsLoading.value = true
  modelsError.value = ''
  const { provider, baseUrl, api } = connection(draft.value)
  try {
    const result = await assistant.listModels(
      { id: assistant.savedProfile?.id, provider, baseUrl, api },
      draft.value.apiKey.trim() || undefined,
      request.signal,
    )
    if (catalogRequest === request) {
      models.value = result
      if (!result.length) {
        reportCatalogFailure('供应商没有返回模型。')
      } else if (openCatalogOnSuccess) {
        manualModel.value = false
        choosingModel.value = true
      }
    }
  } catch (error) {
    if (catalogRequest === request) {
      models.value = []
      reportCatalogFailure(error instanceof Error ? error.message : '无法获取模型列表。')
    }
  } finally {
    if (catalogRequest === request) {
      modelsLoading.value = false
      catalogRequest = undefined
      openCatalogOnSuccess = false
    }
  }
}

function reportCatalogFailure(message: string, notify = openCatalogOnSuccess) {
  modelsError.value = message
  if (notify) toast.error('获取模型失败', { description: message })
}

function scheduleCatalog() {
  if (editingConnection.value || disabled.value || catalogInputError.value ||
      !(previousConnection.value || draft.value.baseUrl.trim() || draft.value.apiKey.trim() || assistant.model?.configured)) return
  clearTimeout(pendingCatalog)
  pendingCatalog = setTimeout(() => { if (!editingConnection.value) void fetchModels() }, 150)
}

watch([
  ready,
  () => draft.value.provider,
  () => draft.value.baseUrl,
  () => draft.value.api,
  () => draft.value.apiKey,
], () => {
  cancelCatalog()
  models.value = []
  modelsError.value = ''
  choosingModel.value = false
  modelsLoading.value = false
  scheduleCatalog()
})
watch(editingConnection, focused => {
  if (!focused && !models.value.length && !modelsError.value && !modelsLoading.value) scheduleCatalog()
})

function chooseModel(id: string) {
  form.setFieldValue('modelId', id)
  choosingModel.value = false
  manualModel.value = false
}

async function loadConfiguration() {
  ready.value = false
  await assistant.loadProfiles()
  if (assistant.savedProfile) {
    form.reset(makeDraft(assistant.savedProfile))
  } else if (settings.model) {
    const model = settings.model.split('/')
    const builtIn = makeDraft({
      ...settings,
      id: '',
      name: settings.profileName ?? '',
      provider: settings.providerId || model[0] || '',
      modelId: settings.modelId || model.slice(1).join('/'),
    })
    form.reset(builtIn)
  }
  ready.value = true
}

onMounted(loadConfiguration)
onUnmounted(cancelCatalog)
</script>

<template>
  <div class="min-w-0">
    <CardContent v-if="assistant.profilesLoading || assistant.profilesError" class="py-4">
      <p v-if="assistant.profilesLoading" class="text-sm text-muted-foreground" role="status">正在读取配置…</p>
      <Alert v-else variant="destructive">
        <AlertTitle>无法读取供应商配置</AlertTitle>
        <AlertDescription class="flex flex-col items-start gap-2">
          <p class="wrap-anywhere">{{ assistant.profilesError }}</p>
          <Button type="button" size="sm" variant="outline" @click="loadConfiguration">重新读取</Button>
        </AlertDescription>
      </Alert>
    </CardContent>
    <form v-else-if="ready" class="min-w-0" @submit.prevent="submit">
      <CardContent class="flex flex-col gap-3 py-4">
        <FieldSet :disabled="disabled" class="min-w-0">
          <FieldLegend variant="label" class="mb-2">连接</FieldLegend>
          <FieldGroup class="grid gap-x-4 gap-y-3 @min-[35rem]/settings:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <form.Field
              v-slot="{ field }" name="provider"
              :validators="{ onSubmit: ({ value }) => providerNamePattern.test(value.trim()) ? undefined : '请填写由字母、数字和连字符组成的供应商名称。' }"
            >
              <Field class="min-w-0 gap-1.5" :data-invalid="field.state.meta.errors.length > 0">
                <FieldLabel :for="formId + '-provider'">供应商名称</FieldLabel>
                <Input
                  :id="formId + '-provider'" :model-value="field.state.value" maxlength="128" placeholder="例如 openai"
                  :aria-invalid="field.state.meta.errors.length > 0" @update:model-value="updateProvider"
                  @focus="editingConnection = true" @blur="editingConnection = false"
                />
                <FieldError v-if="field.state.meta.errors.length" :errors="field.state.meta.errors" />
              </Field>
            </form.Field>
            <Field class="min-w-0 gap-1.5">
              <FieldLabel :for="formId + '-url'">API 地址</FieldLabel>
              <Input
                :id="formId + '-url'" type="url" maxlength="2048" :model-value="draft.baseUrl" :placeholder="defaultAddress ?? 'https://api.example.com/v1'"
                @update:model-value="(value: string | number) => form.setFieldValue('baseUrl', String(value))"
                @focus="editingConnection = true" @blur="editingConnection = false"
              />
              <FieldDescription v-if="defaultAddress">留空使用供应商默认地址。</FieldDescription>
            </Field>
            <form.Field v-slot="{ field }" name="apiKey">
              <Field class="min-w-0 gap-1.5">
                <FieldLabel :for="formId + '-key'">API 密钥</FieldLabel>
                <Input
                  :id="formId + '-key'" type="password" maxlength="8192" autocomplete="new-password"
                  :model-value="field.state.value" :placeholder="previousConnection ? '留空以保留现有凭据' : '输入供应商 API 密钥'"
                  @update:model-value="value => field.handleChange(String(value))"
                  @focus="editingConnection = true" @blur="editingConnection = false"
                />
                <FieldDescription v-if="!previousConnection">使用环境变量或无需认证的本地服务时可留空。</FieldDescription>
              </Field>
            </form.Field>
            <Field class="min-w-0 gap-1.5">
              <FieldLabel :id="formId + '-protocol'">接口协议</FieldLabel>
              <ToggleGroup
                type="single" variant="outline" :spacing="1" class="max-w-full flex-wrap"
                :model-value="draft.api ?? ''" :disabled="disabled" :aria-labelledby="formId + '-protocol'"
                @update:model-value="updateProtocol"
              >
                <ToggleGroupItem v-for="protocol in protocols" :key="protocol.value" :value="protocol.value">{{ protocol.label }}</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription v-if="!draft.api">留空时使用供应商默认协议。</FieldDescription>
            </Field>
          </FieldGroup>
        </FieldSet>

        <Separator />

        <FieldSet :disabled="disabled" class="min-w-0">
          <FieldLegend class="sr-only">模型参数</FieldLegend>
          <FieldGroup class="grid gap-x-4 gap-y-3 @min-[35rem]/settings:grid-cols-[minmax(0,1fr)_9rem]">
            <form.Field
              v-slot="{ field }" name="modelId"
              :validators="{ onSubmit: ({ value }) => /^[a-zA-Z0-9][a-zA-Z0-9._:@-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:@-]*)*$/.test(value.trim()) ? undefined : '请输入供应商提供的模型 ID。' }"
            >
              <Field class="min-w-0 gap-1.5" :data-invalid="field.state.meta.errors.length > 0">
                <FieldLabel :for="formId + '-model'">默认模型</FieldLabel>
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <Button
                    v-if="models.length && !manualModel"
                    :id="formId + '-model'" type="button" variant="outline" class="min-w-36 flex-1 justify-between"
                    aria-haspopup="dialog" :aria-expanded="choosingModel" :aria-invalid="field.state.meta.errors.length > 0"
                    @click="choosingModel = true"
                  >
                    <span class="truncate">{{ selectedModelLabel || '选择默认模型' }}</span>
                    <ChevronDownIcon data-icon="inline-end" class="shrink-0" />
                  </Button>
                  <Input
                    v-else :id="formId + '-model'" class="min-w-36 flex-1" :model-value="field.state.value"
                    maxlength="240" placeholder="输入模型 ID"
                    :aria-invalid="field.state.meta.errors.length > 0" @update:model-value="value => field.handleChange(String(value))"
                  />
                  <Button v-if="models.length" type="button" variant="ghost" @click="manualModel = !manualModel">
                    {{ manualModel ? '使用列表' : '手动输入' }}
                  </Button>
                  <Button
                    type="button" variant="outline" :disabled="disabled"
                    :aria-busy="modelsLoading" @click="fetchModels(true)"
                  >
                    <LoaderCircleIcon v-if="modelsLoading" class="animate-spin" data-icon="inline-start" />
                    <RefreshCwIcon v-else data-icon="inline-start" />
                    {{ modelsLoading ? '正在获取…' : models.length ? '刷新模型' : '获取模型' }}
                  </Button>
                </div>
                <FieldDescription v-if="modelsError" role="status">{{ modelsError }}</FieldDescription>
                <FieldDescription v-else-if="models.length" class="break-all" role="status">
                  已获取 {{ models.length }} 个模型<span v-if="!manualModel && selectedModelLabel !== draft.modelId"> · {{ draft.modelId }}</span>
                </FieldDescription>
                <FieldDescription v-else-if="providerName && !defaultAddress && !draft.baseUrl">填写 API 地址后可获取模型列表。</FieldDescription>
                <FieldError v-if="field.state.meta.errors.length" :errors="field.state.meta.errors" />
              </Field>
            </form.Field>
            <form.Field v-slot="{ field }" name="maxOutputTokens">
              <Field class="min-w-0 gap-1.5">
                <FieldLabel :for="formId + '-output'">输出 Token 上限</FieldLabel>
                <Input
                  :id="formId + '-output'" type="number" min="1" max="200000" step="1"
                  :model-value="field.state.value" placeholder="模型默认"
                  @update:model-value="value => field.handleChange(value === '' ? undefined : Number(value))"
                />
              </Field>
            </form.Field>
          </FieldGroup>
        </FieldSet>

        <Separator />

        <Collapsible>
          <CollapsibleTrigger as-child>
            <Button type="button" size="sm" variant="ghost" class="group w-full justify-between">
              高级设置 <ChevronDownIcon data-icon="inline-end" class="group-data-[state=open]:rotate-180" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent class="pt-3">
            <FieldSet :disabled="disabled" class="min-w-0">
              <FieldLegend class="sr-only">高级设置</FieldLegend>
              <FieldGroup class="grid gap-x-4 gap-y-3 @min-[32rem]/settings:grid-cols-2">
                <Field v-if="reasoningSupported" class="min-w-0 gap-1.5">
                  <FieldLabel>推理强度</FieldLabel>
                  <ToggleGroup
                    type="single" variant="outline" :model-value="draft.reasoningEffort ?? 'default'" :disabled="disabled"
                    aria-label="推理强度" @update:model-value="updateReasoning"
                  >
                    <ToggleGroupItem v-for="option in reasoningOptions" :key="option.value" :value="option.value">{{ option.label }}</ToggleGroupItem>
                  </ToggleGroup>
                  <FieldDescription>较高的强度通常需要更长的响应时间和更多 Token。</FieldDescription>
                </Field>
                <form.Field v-for="item in runtimeFields" :key="item.name" v-slot="{ field }" :name="item.name">
                  <Field class="min-w-0 gap-1.5">
                    <FieldLabel :for="formId + '-' + item.name">{{ item.label }}</FieldLabel>
                    <Input
                      :id="formId + '-' + item.name" type="number" :min="item.min" :max="item.max" :step="item.step"
                      :model-value="field.state.value" :placeholder="item.placeholder"
                      @update:model-value="value => field.handleChange(value === '' ? undefined : Number(value))"
                    />
                  </Field>
                </form.Field>
              </FieldGroup>
            </FieldSet>
          </CollapsibleContent>
        </Collapsible>

        <Alert v-if="legacySettings.length">
          <AlertTitle>已有兼容参数</AlertTitle>
          <AlertDescription class="flex flex-col items-start gap-2">
            <p>这些选项来自已保存的配置。模型拒绝时，可清除后重新测试。</p>
            <dl class="flex flex-wrap gap-x-4 gap-y-1">
              <div v-for="item in legacySettings" :key="item.name" class="flex min-w-0 gap-1">
                <dt class="shrink-0">{{ item.label }}</dt>
                <dd class="min-w-0 break-all font-mono">{{ Array.isArray(draft[item.name]) ? JSON.stringify(draft[item.name]) : draft[item.name] }}</dd>
              </div>
            </dl>
            <Button type="button" size="sm" variant="outline" :disabled="disabled" @click="clearLegacySettings">清除兼容参数</Button>
          </AlertDescription>
        </Alert>
        <Alert v-if="failure" variant="destructive">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription class="wrap-anywhere">{{ failure }}</AlertDescription>
        </Alert>
      </CardContent>
      <Separator />
      <CardFooter class="flex-wrap gap-2 bg-muted/40 py-3">
        <Button type="button" variant="ghost" size="sm" :disabled="!!operation" @click="emit('close')">取消</Button>
        <p v-if="testPassed" class="mr-auto flex items-center gap-2 text-sm text-success" role="status">
          <CheckIcon class="size-4" aria-hidden="true" /> 连接验证通过
        </p>
        <div class="ml-auto flex flex-wrap justify-end gap-2">
          <Button type="submit" size="sm" :disabled="disabled">
            <LoaderCircleIcon v-if="operation === 'save'" class="animate-spin" data-icon="inline-start" />
            {{ operation === 'save' ? '正在保存…' : '保存并启用' }}
          </Button>
          <Button type="submit" size="sm" variant="outline" value="test" class="order-first" :disabled="disabled">
            <LoaderCircleIcon v-if="operation === 'test'" class="animate-spin" data-icon="inline-start" />
            <PlugIcon v-else data-icon="inline-start" />
            {{ operation === 'test' ? '正在测试…' : '测试连接' }}
          </Button>
        </div>
      </CardFooter>
    </form>
    <CommandDialog v-model:open="choosingModel" title="选择默认模型" description="搜索供应商返回的模型。">
      <CommandInput placeholder="搜索模型…" aria-label="搜索模型" />
      <CommandList>
        <CommandEmpty>没有匹配的模型</CommandEmpty>
        <CommandGroup>
          <CommandItem v-for="entry in models" :key="entry.id" :value="entry.id" @select="chooseModel(entry.id)">
            <span class="flex min-w-0 flex-col">
              <span class="truncate">{{ entry.label ?? entry.id }}</span>
              <span v-if="entry.label && entry.label !== entry.id" class="truncate text-xs text-muted-foreground">{{ entry.id }}</span>
            </span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  </div>
</template>
