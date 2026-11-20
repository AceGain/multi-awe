<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'
import { LoaderCircleIcon } from '@lucide/vue'
import { useForm } from '@tanstack/vue-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useAssistantStore } from '@/stores/assistant'

const props = defineProps<{
  model: string
  providerId?: string
  modelId?: string
  url?: string
  api?: 'chat' | 'responses' | 'anthropic-messages'
  profileId?: string
  profileName?: string
  temperature?: number
  maxOutputTokens?: number
  topP?: number
  topK?: number
  presencePenalty?: number
  frequencyPenalty?: number
  stopSequences?: string[]
  seed?: number
  timeoutMs?: number
  maxSteps?: number
  maxRetries?: number
  canCancel?: boolean
}>()
const emit = defineEmits<{
  close: []
  configured: [{ previousModel?: string; model: string }]
}>()
const assistant = useAssistantStore()
const formId = useId()
const providerInput = ref<{ focus: () => void }>()
const saving = ref(false)
const failure = ref('')
const baseUrl = ref(props.url ?? '')
const apiKey = ref('')
const api = ref<'chat' | 'responses' | 'anthropic-messages'>(props.api ?? 'chat')
const editingProfileId = ref(props.profileId)
const profileName = ref(props.profileName ?? '')
const temperature = ref(props.temperature)
const maxOutputTokens = ref(props.maxOutputTokens)
const topP = ref(props.topP)
const topK = ref(props.topK)
const presencePenalty = ref(props.presencePenalty)
const frequencyPenalty = ref(props.frequencyPenalty)
const stopSequences = ref(props.stopSequences?.join(', ') ?? '')
const seed = ref(props.seed)
const timeoutMs = ref(props.timeoutMs)
const maxSteps = ref(props.maxSteps)
const maxRetries = ref(props.maxRetries)
const separator = props.model.indexOf('/')
const parsedProviderId = separator > 0 ? props.model.slice(0, separator) : ''
const parsedModelId = separator > 0 ? props.model.slice(separator + 1) : props.model
const form = useForm({
  defaultValues: {
    providerId: props.providerId ?? parsedProviderId,
    modelId: props.modelId ?? parsedModelId,
  },
  onSubmit: async ({ value }) => {
    if (saving.value) return
    saving.value = true
    failure.value = ''
    try {
      const profileId = editingProfileId.value ?? (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)
      const profileNameValue = profileName.value.trim() || `${value.providerId.trim()}/${value.modelId.trim()}`
      const profileCreatedAt = assistant.profiles.find(profile => profile.id === profileId)?.createdAt ?? Date.now()
      const configured = await assistant.configure({
        profileId,
        profileName: profileNameValue,
        providerId: value.providerId.trim(),
        modelId: value.modelId.trim(),
        url: baseUrl.value.trim() || undefined,
        api: baseUrl.value.trim() ? api.value : undefined,
        apiKey: apiKey.value.trim() || undefined,
        temperature: temperature.value,
        maxOutputTokens: maxOutputTokens.value,
        topP: topP.value,
        topK: topK.value,
        presencePenalty: presencePenalty.value,
        frequencyPenalty: frequencyPenalty.value,
        stopSequences: stopSequences.value.split(',').map(value => value.trim()).filter(Boolean),
        seed: seed.value,
        timeoutMs: timeoutMs.value,
        maxSteps: maxSteps.value,
        maxRetries: maxRetries.value,
      })
      if (!assistant.model?.configured) throw new Error('请填写模型提供方的 API 密钥。')
      const profile = {
        id: profileId,
        name: profileNameValue,
        provider: value.providerId.trim(),
        modelId: value.modelId.trim(),
        baseUrl: baseUrl.value.trim() || undefined,
        api: baseUrl.value.trim() ? api.value : undefined,
        temperature: temperature.value,
        maxOutputTokens: maxOutputTokens.value,
        topP: topP.value,
        topK: topK.value,
        presencePenalty: presencePenalty.value,
        frequencyPenalty: frequencyPenalty.value,
        stopSequences: stopSequences.value.split(',').map(value => value.trim()).filter(Boolean),
        seed: seed.value,
        timeoutMs: timeoutMs.value,
        maxSteps: maxSteps.value,
        maxRetries: maxRetries.value,
        updatedAt: Date.now(),
        createdAt: profileCreatedAt,
      }
      await assistant.saveProfile(profile, apiKey.value.trim() || undefined)
      apiKey.value = ''
      emit('configured', configured)
      emit('close')
    } catch (error) {
      failure.value = error instanceof Error ? error.message : '无法配置模型。'
    } finally {
      saving.value = false
    }
  },
})

async function activateProfile(profile: typeof assistant.profiles[number]) {
  failure.value = ''
  try {
    const configured = await assistant.activateProfile(profile)
    if (!assistant.model?.configured) throw new Error('此配置缺少可用的 API 密钥。')
    emit('configured', configured)
    emit('close')
  } catch (error) {
    failure.value = error instanceof Error ? error.message : '无法切换供应商配置。'
    editingProfileId.value = profile.id
    form.setFieldValue('providerId', profile.provider)
    form.setFieldValue('modelId', profile.modelId)
    baseUrl.value = profile.baseUrl ?? ''
    api.value = profile.api ?? 'chat'
    temperature.value = profile.temperature
    maxOutputTokens.value = profile.maxOutputTokens
    topP.value = profile.topP
    topK.value = profile.topK
    presencePenalty.value = profile.presencePenalty
    frequencyPenalty.value = profile.frequencyPenalty
    stopSequences.value = profile.stopSequences?.join(', ') ?? ''
    seed.value = profile.seed
    timeoutMs.value = profile.timeoutMs
    maxSteps.value = profile.maxSteps
    maxRetries.value = profile.maxRetries
  }
}

function startNewProfile() {
  editingProfileId.value = undefined
  form.setFieldValue('providerId', '')
  form.setFieldValue('modelId', '')
  profileName.value = ''
  baseUrl.value = ''
  apiKey.value = ''
  api.value = 'chat'
  temperature.value = undefined
  maxOutputTokens.value = undefined
  topP.value = undefined
  topK.value = undefined
  presencePenalty.value = undefined
  frequencyPenalty.value = undefined
  stopSequences.value = ''
  seed.value = undefined
  timeoutMs.value = undefined
  maxSteps.value = undefined
  maxRetries.value = undefined
  failure.value = ''
  providerInput.value?.focus()
}

async function removeProfile(profile: typeof assistant.profiles[number]) {
  if (!window.confirm(`删除已保存的「${profile.name}」配置？`)) return
  try {
    await assistant.deleteProfile(profile.id)
  } catch (error) {
    failure.value = error instanceof Error ? error.message : '无法删除供应商配置。'
  }
}

onMounted(async () => {
  providerInput.value?.focus()
  await assistant.loadProfiles()
})
</script>

<template>
  <form class="w-full max-w-xl" @submit.prevent="form.handleSubmit()">
    <Card size="sm">
      <CardHeader>
        <CardTitle>连接模型</CardTitle>
        <CardDescription>填写供应商和模型。已登记供应商可直接使用，自定义供应商需要填写兼容 OpenAI 的 API 地址。</CardDescription>
        <div v-if="assistant.profiles.length" class="flex flex-wrap gap-2 pt-2" aria-label="已保存的供应商配置">
          <div v-for="profile in assistant.profiles" :key="profile.id" class="flex items-center gap-1">
            <Button
              type="button" variant="outline" size="sm" :disabled="saving || profile.id === editingProfileId"
              @click="activateProfile(profile)"
            >{{ profile.name }}</Button>
            <Button
              type="button" variant="ghost" size="icon-sm" :disabled="saving"
              :aria-label="`删除 ${profile.name}`" @click="removeProfile(profile)"
            >×</Button>
          </div>
          <Button type="button" variant="outline" size="sm" :disabled="saving" @click="startNewProfile">新增配置</Button>
        </div>
        <p v-if="assistant.profilesError" class="text-sm text-destructive" role="alert">{{ assistant.profilesError }}</p>
      </CardHeader>
      <CardContent>
        <FieldGroup class="gap-3">
          <form.Field
            v-slot="{ field }" name="providerId"
            :validators="{ onSubmit: ({ value }) => value.trim() && !value.includes('/') ? undefined : '请填写不含斜杠的供应商标识。' }"
          >
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel :for="`${formId}-provider`">供应商</FieldLabel>
              <Input
                :id="`${formId}-provider`" placeholder="openai、anthropic 或自定义标识"
                ref="providerInput" :model-value="field.state.value"
                :aria-invalid="field.state.meta.errors.length > 0" :disabled="saving"
                @update:model-value="value => field.handleChange(String(value))"
              />
              <FieldError v-if="field.state.meta.errors.length" :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field
            v-slot="{ field }" name="modelId"
            :validators="{ onSubmit: ({ value }) => value.trim() ? undefined : '请填写模型名称。' }"
          >
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel :for="`${formId}-model`">模型</FieldLabel>
              <Input
                :id="`${formId}-model`" placeholder="模型名称，例如 gpt-4o"
                :model-value="field.state.value" :aria-invalid="field.state.meta.errors.length > 0" :disabled="saving"
                @update:model-value="value => field.handleChange(String(value))"
              />
              <FieldError v-if="field.state.meta.errors.length" :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <Field>
            <FieldLabel :for="`${formId}-profile-name`">配置名称</FieldLabel>
            <Input
              :id="`${formId}-profile-name`" placeholder="例如 公司 OpenAI"
              :model-value="profileName" :disabled="saving"
              @update:model-value="(value: unknown) => { profileName = String(value) }"
            />
            <p class="text-sm text-muted-foreground">用于区分已保存的供应商配置。</p>
          </Field>
          <Field>
            <FieldLabel :for="`${formId}-url`">API 地址</FieldLabel>
            <Input
              :id="`${formId}-url`" type="url" placeholder="已登记供应商可留空，例如 https://api.example.com/v1"
              :model-value="baseUrl" :disabled="saving"
              @update:model-value="(value: unknown) => { baseUrl = String(value) }"
            />
            <p class="text-sm text-muted-foreground">用于自定义供应商或兼容 OpenAI API 的中转服务。</p>
          </Field>
          <Field>
            <FieldLabel>接口协议</FieldLabel>
            <ToggleGroup
              type="single" variant="outline" size="sm" :model-value="api" :disabled="saving"
              aria-label="接口协议"
              @update:model-value="value => { if (value === 'chat' || value === 'responses' || value === 'anthropic-messages') api = value }"
            >
              <ToggleGroupItem value="chat">Chat Completions</ToggleGroupItem>
              <ToggleGroupItem value="responses">Responses</ToggleGroupItem>
              <ToggleGroupItem value="anthropic-messages">Anthropic Messages</ToggleGroupItem>
            </ToggleGroup>
            <p class="text-sm text-muted-foreground">自定义地址请按服务实际支持的协议选择。</p>
          </Field>
          <details class="rounded-md border px-3 py-2">
            <summary class="cursor-pointer text-sm font-medium">高级参数</summary>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel :for="`${formId}-temperature`">Temperature</FieldLabel>
                <Input
                  :id="`${formId}-temperature`" type="number" min="0" max="2" step="0.1"
                  placeholder="默认" :model-value="temperature" :disabled="saving"
                  @update:model-value="(value: unknown) => { temperature = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-max-output`">最大输出 Token</FieldLabel>
                <Input
                  :id="`${formId}-max-output`" type="number" min="1" max="131072" step="1"
                  placeholder="默认" :model-value="maxOutputTokens" :disabled="saving"
                  @update:model-value="(value: unknown) => { maxOutputTokens = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-top-p`">Top P</FieldLabel>
                <Input
                  :id="`${formId}-top-p`" type="number" min="0" max="1" step="0.05"
                  placeholder="默认" :model-value="topP" :disabled="saving"
                  @update:model-value="(value: unknown) => { topP = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-top-k`">Top K</FieldLabel>
                <Input
                  :id="`${formId}-top-k`" type="number" min="0" max="10000" step="1"
                  placeholder="默认" :model-value="topK" :disabled="saving"
                  @update:model-value="(value: unknown) => { topK = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-presence-penalty`">Presence Penalty</FieldLabel>
                <Input
                  :id="`${formId}-presence-penalty`" type="number" min="-2" max="2" step="0.1"
                  placeholder="默认" :model-value="presencePenalty" :disabled="saving"
                  @update:model-value="(value: unknown) => { presencePenalty = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-frequency-penalty`">Frequency Penalty</FieldLabel>
                <Input
                  :id="`${formId}-frequency-penalty`" type="number" min="-2" max="2" step="0.1"
                  placeholder="默认" :model-value="frequencyPenalty" :disabled="saving"
                  @update:model-value="(value: unknown) => { frequencyPenalty = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-seed`">随机种子</FieldLabel>
                <Input
                  :id="`${formId}-seed`" type="number" min="0" max="2147483647" step="1"
                  placeholder="默认" :model-value="seed" :disabled="saving"
                  @update:model-value="(value: unknown) => { seed = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field class="sm:col-span-2">
                <FieldLabel :for="`${formId}-stop-sequences`">停止序列</FieldLabel>
                <Input
                  :id="`${formId}-stop-sequences`" placeholder="用逗号分隔，例如 END,###"
                  :model-value="stopSequences" :disabled="saving"
                  @update:model-value="(value: unknown) => { stopSequences = String(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-timeout`">请求超时（毫秒）</FieldLabel>
                <Input
                  :id="`${formId}-timeout`" type="number" min="1000" max="300000" step="1000"
                  placeholder="默认" :model-value="timeoutMs" :disabled="saving"
                  @update:model-value="(value: unknown) => { timeoutMs = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-steps`">最大工具步骤</FieldLabel>
                <Input
                  :id="`${formId}-steps`" type="number" min="1" max="32" step="1"
                  placeholder="6" :model-value="maxSteps" :disabled="saving"
                  @update:model-value="(value: unknown) => { maxSteps = value === '' ? undefined : Number(value) }"
                />
              </Field>
              <Field>
                <FieldLabel :for="`${formId}-retries`">失败重试次数</FieldLabel>
                <Input
                  :id="`${formId}-retries`" type="number" min="0" max="8" step="1"
                  placeholder="默认" :model-value="maxRetries" :disabled="saving"
                  @update:model-value="(value: unknown) => { maxRetries = value === '' ? undefined : Number(value) }"
                />
              </Field>
            </div>
          </details>
          <Field>
            <FieldLabel :for="`${formId}-api-key`">API 密钥</FieldLabel>
            <Input
              :id="`${formId}-api-key`" type="password" placeholder="已设置环境凭据时可留空"
              :model-value="apiKey" :disabled="saving"
              @update:model-value="(value: unknown) => { apiKey = String(value) }"
            />
          </Field>
          <FieldError v-if="failure">{{ failure }}</FieldError>
        </FieldGroup>
      </CardContent>
      <CardFooter class="justify-end gap-2">
        <Button v-if="canCancel" type="button" variant="outline" size="sm" :disabled="saving" @click="emit('close')">取消</Button>
        <Button type="submit" size="sm" :disabled="saving">
          <LoaderCircleIcon v-if="saving" class="animate-spin" data-icon="inline-start" />
          {{ saving ? '正在连接…' : '使用此模型' }}
        </Button>
      </CardFooter>
    </Card>
  </form>
</template>
