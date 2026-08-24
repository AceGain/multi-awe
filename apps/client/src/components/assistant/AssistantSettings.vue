<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowRightIcon, LoaderCircleIcon } from '@lucide/vue'
import { RouterLink, useRoute } from 'vue-router'
import SettingsRow from '@/components/SettingsRow.vue'
import AssistantModelForm from '@/components/assistant/AssistantModelForm.vue'
import AssistantWorkspaceSettings from '@/components/assistant/AssistantWorkspaceSettings.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useSettingsDialogStore } from '@/stores/settings-dialog'

const assistant = useAssistantStore()
const route = useRoute()
const settings = useSettingsDialogStore()
const editingProvider = ref(false)
const providerBusy = ref(false)
const editingSearch = ref(false)
const tavilyKey = ref('')
const savingKey = ref(false)
const canOpenAssistant = computed(() => assistant.model?.configured && route.name !== 'assistant')
const editableModel = computed(() => (
  desktop && !assistant.connecting && !assistant.connectionError && !assistant.busy ? assistant.model : undefined
))

watch(() => settings.providerEditorRequested, (requested) => {
  if (!requested) return
  editingProvider.value = true
  settings.providerEditorRequested = false
}, { immediate: true })

watch(editableModel, (model) => {
  if (model) return
  editingProvider.value = false
  providerBusy.value = false
  editingSearch.value = false
})

watch(editingSearch, (open) => {
  if (!open) tavilyKey.value = ''
})

async function saveKey(key: string) {
  if (savingKey.value) return
  savingKey.value = true
  try {
    await assistant.syncTavilyKey(key.trim())
    if (!assistant.tavilyError) editingSearch.value = false
  } finally { savingKey.value = false }
}

onMounted(() => { void assistant.connect() })
</script>

<template>
  <div class="min-w-0">
    <AssistantWorkspaceSettings v-if="desktop" />

    <SettingsRow
      v-model:editing="editingProvider"
      title="AI 供应商"
      :edit-label="assistant.model?.configured || assistant.savedProfile ? '编辑' : '配置'"
      :edit-disabled="providerBusy"
    >
      <template #summary>
        <p v-if="!desktop">请在桌面应用中配置 AI 供应商</p>
        <p v-else-if="assistant.connecting" class="flex items-center gap-2" role="status">
          <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" /> 正在连接助手服务…
        </p>
        <div v-else-if="assistant.connectionError || assistant.providerRestoreError" role="alert">
          <p class="text-destructive">{{ assistant.connectionError ? '无法连接助手服务' : '无法恢复 AI 供应商配置' }}</p>
          <p>{{ assistant.connectionError || assistant.providerRestoreError }}</p>
        </div>
        <p v-else-if="assistant.busy">完成或取消当前对话后可编辑供应商配置。</p>
        <p v-else-if="assistant.model?.configured" class="select-text">{{ assistant.model.model }}</p>
        <p v-else>尚未启用模型</p>
      </template>
      <template v-if="assistant.connectionError || assistant.providerRestoreError || canOpenAssistant" #actions>
        <Button v-if="assistant.connectionError || assistant.providerRestoreError" type="button" variant="ghost" size="sm" @click="assistant.connect(true)">
          {{ assistant.connectionError ? '重新连接' : '重新读取' }}
        </Button>
        <Button v-else as-child variant="ghost" size="sm">
          <RouterLink :to="{ name: 'assistant' }" @click="settings.open = false">
            打开助手 <ArrowRightIcon data-icon="inline-end" />
          </RouterLink>
        </Button>
      </template>
      <template v-if="editableModel" #editor>
        <Card size="sm" class="min-w-0 data-[size=sm]:py-0">
          <AssistantModelForm
            :settings="editableModel"
            @busy="providerBusy = $event"
            @close="editingProvider = false"
          />
        </Card>
      </template>
    </SettingsRow>

    <SettingsRow
      v-if="editableModel"
      v-model:editing="editingSearch"
      title="网页搜索"
      :edit-disabled="savingKey"
    >
      <template #summary>
        <p>{{ assistant.tavilyConfigured ? '已配置 Tavily API 密钥' : '尚未配置 Tavily API 密钥' }}</p>
        <FieldError v-if="!editingSearch && assistant.tavilyError" :errors="[assistant.tavilyError]" />
      </template>
      <template #editor>
        <form @submit.prevent="saveKey(tavilyKey)">
          <FieldGroup class="grid items-start gap-x-3 gap-y-2 @min-[32rem]/settings:grid-cols-[minmax(0,1fr)_auto]">
            <Field :data-invalid="!!assistant.tavilyError" class="min-w-0 gap-2">
              <FieldLabel for="tavily-search-key" class="sr-only">Tavily API 密钥</FieldLabel>
              <Input
                id="tavily-search-key" v-model="tavilyKey" type="password" autocomplete="off" maxlength="2048"
                :placeholder="assistant.tavilyConfigured ? '已配置，可输入新密钥' : '输入 Tavily API 密钥'"
                :aria-invalid="!!assistant.tavilyError"
                :aria-describedby="assistant.tavilyError ? 'tavily-search-key-error' : undefined"
                :disabled="savingKey"
              />
              <FieldError v-if="assistant.tavilyError" id="tavily-search-key-error" :errors="[assistant.tavilyError]" />
            </Field>
            <div class="flex flex-wrap justify-end gap-2">
              <Button v-if="assistant.tavilyKeySaved" type="button" variant="ghost" :disabled="savingKey" @click="saveKey('')">清除已保存密钥</Button>
              <Button type="submit" variant="outline" :disabled="savingKey || !tavilyKey.trim()">保存密钥</Button>
            </div>
          </FieldGroup>
        </form>
      </template>
    </SettingsRow>
  </div>
</template>
