<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { ArrowDownIcon, ArrowUpIcon, FolderOpenIcon, LoaderCircleIcon } from '@lucide/vue'
import { useForm } from '@tanstack/vue-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { chooseDirectory, native } from '@/services/native'
import type { AssistantField, AssistantPlan, AssistantValue } from '@/services/assistant-actions'

const props = defineProps<{
  plan: Extract<AssistantPlan, { kind: 'form' }>
  busy: boolean
  error?: string
}>()
const emit = defineEmits<{ submit: [values: Record<string, AssistantValue>]; cancel: [] }>()
const formId = useId()
const picking = ref('')
const pickerError = ref('')
const defaults = { ...props.plan.values }
for (const field of props.plan.fields) {
  defaults[field.name] ??= field.kind === 'checkbox' ? false : field.kind === 'order' ? [] : ''
}
const form = useForm({ defaultValues: defaults, onSubmit: ({ value }) => emit('submit', value) })
const values = form.useStore(state => state.values)
const visibleFields = computed(() => props.plan.fields.filter(field => !field.visibleWhen ||
  field.visibleWhen.values.includes(String(values.value[field.visibleWhen.name] ?? '')),
))

function validate(field: AssistantField, value: AssistantValue) {
  if (field.required && (typeof value === 'string' ? !value.trim() : Array.isArray(value) && value.length === 0)) {
    return `请填写或选择${field.label}。`
  }
}

function order(value: AssistantValue | undefined) {
  return Array.isArray(value) ? value : []
}

function move(field: string, index: number, step: 1 | -1) {
  const ids = [...order(values.value[field])]
  const other = index + step
  if (other < 0 || other >= ids.length) return
  const selected = ids[index]!
  ids[index] = ids[other]!
  ids[other] = selected
  form.setFieldValue(field, ids)
}

async function browse(field: AssistantField) {
  if (picking.value || props.busy) return
  picking.value = field.name
  pickerError.value = ''
  try {
    const path = field.kind === 'directory'
      ? await chooseDirectory()
      : await native<string | null>({ action: 'chooseMigrationFile', save: field.kind === 'saveFile' })
    if (path) form.setFieldValue(field.name, path)
  } catch (error) {
    pickerError.value = error instanceof Error ? error.message : '无法打开系统选择器。'
  } finally {
    picking.value = ''
  }
}
</script>

<template>
  <form class="w-full max-w-xl" @submit.prevent="!busy && !picking && form.handleSubmit()">
  <Card size="sm" :aria-busy="busy || !!picking">
    <CardHeader>
      <CardTitle>{{ plan.title }}</CardTitle>
      <CardDescription v-if="plan.description">{{ plan.description }}</CardDescription>
    </CardHeader>
    <CardContent v-if="visibleFields.length || error || pickerError || plan.details">
      <div class="flex flex-col gap-3">
        <FieldGroup v-if="visibleFields.length" class="gap-3">
          <form.Field
            v-for="field in visibleFields"
            :key="field.name"
            v-slot="{ field: input }"
            :name="field.name"
            :validators="{ onSubmit: ({ value }) => validate(field, value) }"
          >
            <Field
              :orientation="field.kind === 'checkbox' ? 'horizontal' : 'vertical'"
              :data-invalid="input.state.meta.errors.length > 0"
              :data-disabled="busy"
            >
              <Checkbox
                v-if="field.kind === 'checkbox'"
                :id="`${formId}-${field.name}`"
                :model-value="input.state.value === true"
                :disabled="busy"
                @update:model-value="value => input.handleChange(value === true)"
              />
              <FieldLabel :id="`${formId}-${field.name}-label`" :for="`${formId}-${field.name}`">
                {{ field.label }}
              </FieldLabel>
              <ToggleGroup
                v-if="field.kind === 'options'"
                :id="`${formId}-${field.name}`"
                type="single"
                variant="outline"
                size="sm"
                :spacing="1"
                class="max-h-44 max-w-full flex-wrap overflow-y-auto"
                :aria-labelledby="`${formId}-${field.name}-label`"
                :aria-invalid="input.state.meta.errors.length > 0"
                :model-value="String(input.state.value)"
                :disabled="busy"
                @update:model-value="value => input.handleChange(String(value ?? ''))"
              >
                <ToggleGroupItem v-for="option in field.options" :key="option.value" :value="option.value">
                  {{ option.label }}
                </ToggleGroupItem>
              </ToggleGroup>
              <ol v-else-if="field.kind === 'order'" class="flex max-h-56 list-decimal flex-col gap-1 overflow-y-auto pl-5">
                <li v-for="(value, index) in order(input.state.value)" :key="value">
                  <div class="flex items-center justify-between gap-2">
                    <span class="min-w-0 truncate">{{ field.options?.find(option => option.value === value)?.label ?? value }}</span>
                    <div class="flex gap-1">
                      <Button
                        type="button" variant="ghost" size="icon-sm" :disabled="busy || index === 0"
                        :aria-label="`上移 ${field.options?.find(option => option.value === value)?.label ?? value}`"
                        @click="move(field.name, index, -1)"
                      ><ArrowUpIcon /></Button>
                      <Button
                        type="button" variant="ghost" size="icon-sm" :disabled="busy || index === order(input.state.value).length - 1"
                        :aria-label="`下移 ${field.options?.find(option => option.value === value)?.label ?? value}`"
                        @click="move(field.name, index, 1)"
                      ><ArrowDownIcon /></Button>
                    </div>
                  </div>
                </li>
              </ol>
              <Textarea
                v-else-if="field.kind === 'textarea'"
                :id="`${formId}-${field.name}`"
                :model-value="String(input.state.value)"
                :aria-invalid="input.state.meta.errors.length > 0"
                :disabled="busy"
                @update:model-value="value => input.handleChange(String(value))"
              />
              <InputGroup v-else-if="field.kind === 'directory' || field.kind === 'openFile' || field.kind === 'saveFile'">
                <InputGroupInput
                  :id="`${formId}-${field.name}`"
                  :model-value="String(input.state.value)"
                  :aria-invalid="input.state.meta.errors.length > 0"
                  :disabled="busy"
                  @update:model-value="(value: unknown) => input.handleChange(String(value))"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    type="button" size="icon-sm" :aria-label="`选择${field.label}`" :disabled="busy || !!picking"
                    @click="browse(field)"
                  ><FolderOpenIcon /></InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <Input
                v-else-if="field.kind !== 'checkbox'"
                :id="`${formId}-${field.name}`"
                :type="field.kind === 'password' || field.kind === 'color' ? field.kind : 'text'"
                :class="field.kind === 'color' ? 'w-14' : undefined"
                :model-value="String(input.state.value)"
                :aria-invalid="input.state.meta.errors.length > 0"
                :disabled="busy"
                @update:model-value="value => input.handleChange(String(value))"
              />
              <FieldError v-if="input.state.meta.errors.length" :errors="input.state.meta.errors" />
            </Field>
          </form.Field>
        </FieldGroup>
        <FieldDescription v-if="plan.details" class="break-words whitespace-pre-wrap">{{ plan.details }}</FieldDescription>
        <FieldError v-if="error || pickerError">{{ error || pickerError }}</FieldError>
      </div>
    </CardContent>
    <CardFooter class="justify-end gap-2">
      <Button type="button" variant="outline" size="sm" :disabled="busy || !!picking" @click="emit('cancel')">取消</Button>
      <Button size="sm" type="submit" :disabled="busy || !!picking">
        <LoaderCircleIcon v-if="busy" class="animate-spin" data-icon="inline-start" />
        {{ busy ? '执行中…' : plan.submitLabel }}
      </Button>
    </CardFooter>
  </Card>
  </form>
</template>
