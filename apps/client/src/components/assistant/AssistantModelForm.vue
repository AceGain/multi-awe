<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'
import { LoaderCircleIcon } from '@lucide/vue'
import { useForm } from '@tanstack/vue-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { useAssistantStore } from '@/stores/assistant'

const props = defineProps<{ model: string; canCancel?: boolean }>()
const emit = defineEmits<{
  close: []
  configured: [{ previousModel?: string; model: string }]
}>()
const assistant = useAssistantStore()
const formId = useId()
const modelInput = ref<{ focus: () => void }>()
const saving = ref(false)
const failure = ref('')
const form = useForm({
  defaultValues: { model: props.model, apiKey: '' },
  onSubmit: async ({ value }) => {
    if (saving.value) return
    saving.value = true
    failure.value = ''
    try {
      const configured = await assistant.configure({ model: value.model.trim(), apiKey: value.apiKey.trim() || undefined })
      if (!assistant.model?.configured) throw new Error('请填写模型提供方的 API 密钥。')
      form.setFieldValue('apiKey', '')
      emit('configured', configured)
      emit('close')
    } catch (error) {
      failure.value = error instanceof Error ? error.message : '无法配置模型。'
    } finally {
      saving.value = false
    }
  },
})

onMounted(() => modelInput.value?.focus())
</script>

<template>
  <form class="w-full max-w-xl" @submit.prevent="form.handleSubmit()">
    <Card size="sm">
      <CardHeader>
        <CardTitle>连接模型</CardTitle>
        <CardDescription>使用你有权访问的模型。密钥仅用于本机助手服务的模型请求。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup class="gap-3">
          <form.Field
            v-slot="{ field }" name="model"
            :validators="{ onSubmit: ({ value }) => value.trim().includes('/') ? undefined : '请按 provider/model 格式填写模型。' }"
          >
            <Field :data-invalid="field.state.meta.errors.length > 0">
              <FieldLabel :for="`${formId}-model`">模型</FieldLabel>
              <Input
                :id="`${formId}-model`" placeholder="provider/model" :model-value="field.state.value"
                ref="modelInput" :aria-invalid="field.state.meta.errors.length > 0" :disabled="saving"
                @update:model-value="value => field.handleChange(String(value))"
              />
              <FieldError v-if="field.state.meta.errors.length" :errors="field.state.meta.errors" />
            </Field>
          </form.Field>
          <form.Field v-slot="{ field }" name="apiKey">
            <Field>
              <FieldLabel :for="`${formId}-api-key`">API 密钥</FieldLabel>
              <Input
                :id="`${formId}-api-key`" type="password" placeholder="已设置环境凭据时可留空"
                :model-value="field.state.value" :disabled="saving"
                @update:model-value="value => field.handleChange(String(value))"
              />
            </Field>
          </form.Field>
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
