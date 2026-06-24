<script setup lang="ts">
import type { ProxyConfig } from '@multi-awe/shared'
import {
  Field,
  FieldContent,
  FieldLabel,
  FieldError,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Button } from '@/components/ui/button'
import { ref } from 'vue'
import { native } from '@/services/native'
import { cn } from '@/lib/utils'
import FieldHelp from '@/components/FieldHelp.vue'

const model = defineModel<ProxyConfig>({ required: true })
const props = withDefaults(
  defineProps<{ disabled?: boolean; id?: string; errors?: string[]; compact?: boolean }>(),
  {
    id: 'proxy',
  },
)
const checking = ref(false)
const result = ref('')
async function check() {
  checking.value = true
  try {
    const data = await native<{ message: string; address: string | null }>({
      action: 'checkProxy',
      proxy: model.value,
    })
    result.value = `${data.address ? data.address + ' · ' : ''}${data.message}`
  } catch (reason) {
    result.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <Field
    :orientation="compact ? 'responsive' : 'vertical'"
    :class="
      cn(
        compact &&
          '@md/field-group:*:data-[slot=field-label]:w-28 @md/field-group:*:data-[slot=field-label]:flex-none',
      )
    "
    :data-disabled="disabled"
    :data-invalid="!!errors?.length"
  >
    <div data-slot="field-label" class="flex items-center gap-1">
      <FieldLabel :id="`${props.id}-label`">网络代理</FieldLabel>
      <FieldHelp label="网络代理" text="启动时应用到桌面网络和 Codex。代理变更下次启动生效。" />
    </div>
    <FieldContent :class="cn('min-w-0', !compact && 'gap-3')">
      <div class="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          :size="compact ? 'sm' : 'default'"
          :model-value="model.mode"
          :disabled="disabled"
          :aria-labelledby="`${props.id}-label`"
          @update:model-value="
            (value) => {
              if (value) {
                model = { ...model, mode: value as ProxyConfig['mode'] }
                result = ''
              }
            }
          "
        >
          <ToggleGroupItem value="system">跟随系统</ToggleGroupItem>
          <ToggleGroupItem value="manual">手动指定</ToggleGroupItem>
          <ToggleGroupItem value="direct">直连</ToggleGroupItem>
        </ToggleGroup>
        <Button
          v-if="compact"
          type="button"
          variant="outline"
          size="sm"
          :disabled="disabled || checking"
          @click="check"
        >
          {{ checking ? '检查中…' : '检查代理' }}
        </Button>
      </div>
      <Input
        v-if="model.mode === 'manual'"
        :id="`${props.id}-url`"
        :model-value="model.url"
        :aria-invalid="!!errors?.length"
        :disabled="disabled"
        aria-label="HTTP 代理地址"
        placeholder="http://127.0.0.1:7890"
        @update:model-value="
          (value: string | number) => {
            model = { ...model, url: String(value) }
            result = ''
          }
        "
      />
      <FieldError :errors="errors" />
      <div v-if="!compact">
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="disabled || checking"
          @click="check"
        >
          {{ checking ? '检查中…' : '检查代理' }}
        </Button>
      </div>
      <p v-if="result" class="text-sm text-muted-foreground" role="status">{{ result }}</p>
    </FieldContent>
  </Field>
</template>
