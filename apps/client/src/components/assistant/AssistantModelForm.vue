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
  api?: 'chat' | 'responses'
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
const api = ref<'chat' | 'responses'>(props.api ?? 'chat')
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
      const configured = await assistant.configure({
        providerId: value.providerId.trim(),
        modelId: value.modelId.trim(),
        url: baseUrl.value.trim() || undefined,
        api: baseUrl.value.trim() ? api.value : undefined,
        apiKey: apiKey.value.trim() || undefined,
      })
      if (!assistant.model?.configured) throw new Error('请填写模型提供方的 API 密钥。')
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

onMounted(() => providerInput.value?.focus())
</script>

<template>
  <form class="w-full max-w-xl" @submit.prevent="form.handleSubmit()">
    <Card size="sm">
      <CardHeader>
        <CardTitle>连接模型</CardTitle>
        <CardDescription>填写供应商和模型。已登记供应商可直接使用，自定义供应商需要填写兼容 OpenAI 的 API 地址。</CardDescription>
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
              @update:model-value="value => { if (value === 'chat' || value === 'responses') api = value }"
            >
              <ToggleGroupItem value="chat">Chat Completions</ToggleGroupItem>
              <ToggleGroupItem value="responses">Responses</ToggleGroupItem>
            </ToggleGroup>
            <p class="text-sm text-muted-foreground">自定义地址请按服务实际支持的协议选择。</p>
          </Field>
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
