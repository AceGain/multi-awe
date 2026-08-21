<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { LoaderCircleIcon } from '@lucide/vue'
import { RouterLink, useRoute } from 'vue-router'
import AssistantModelForm from '@/components/assistant/AssistantModelForm.vue'
import AssistantWorkspaceSettings from '@/components/assistant/AssistantWorkspaceSettings.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useSettingsDialogStore } from '@/stores/settings-dialog'

const assistant = useAssistantStore()
const route = useRoute()
const settings = useSettingsDialogStore()
const tavilyKey = ref('')
const savingKey = ref(false)
async function saveKey(key: string) {
  savingKey.value = true
  try {
    await assistant.syncTavilyKey(key.trim())
    if (!assistant.tavilyError) tavilyKey.value = ''
  } finally { savingKey.value = false }
}

onMounted(() => { void assistant.connect() })
</script>

<template>
  <AssistantWorkspaceSettings v-if="desktop" class="mb-5 border-b pb-5" />
  <section aria-labelledby="assistant-settings-title" class="flex w-full min-w-0 flex-col gap-4">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="assistant-settings-title" class="text-lg font-semibold">AI 供应商</h2>
      <Button v-if="assistant.model?.configured && route.name !== 'assistant'" as-child variant="outline" size="sm">
        <RouterLink :to="{ name: 'assistant' }" @click="settings.open = false">打开助手</RouterLink>
      </Button>
    </header>
    <Alert v-if="!desktop">
      <AlertTitle>请在桌面应用中配置 AI 供应商</AlertTitle>
      <AlertDescription>供应商配置和 API 密钥由 MultiAWE 桌面应用保存在本机。</AlertDescription>
    </Alert>
    <p v-else-if="assistant.connecting" class="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <LoaderCircleIcon class="size-4 animate-spin" aria-hidden="true" /> 正在连接助手服务…
    </p>
    <Alert v-else-if="assistant.connectionError" variant="destructive">
      <AlertTitle>无法连接助手服务</AlertTitle>
      <AlertDescription class="flex flex-col items-start gap-2">
        <p class="break-words">{{ assistant.connectionError }}</p>
        <Button variant="outline" size="sm" @click="assistant.connect(true)">重新连接</Button>
      </AlertDescription>
    </Alert>
    <Alert v-else-if="assistant.busy">
      <AlertTitle>助手正在处理当前对话</AlertTitle>
      <AlertDescription class="flex flex-col items-start gap-2">
        <p>完成或取消助手中的操作后，可以更改供应商配置。</p>
      </AlertDescription>
    </Alert>
    <template v-else-if="assistant.model">
      <AssistantModelForm :settings="assistant.model" />
      <form class="flex flex-col gap-2 border-t pt-4" @submit.prevent="saveKey(tavilyKey)">
        <Label for="tavily-search-key">Tavily 搜索 API 密钥</Label>
        <Input id="tavily-search-key" v-model="tavilyKey" type="password" autocomplete="off" maxlength="2048"
          :placeholder="assistant.tavilyConfigured ? '已配置，可输入新密钥' : '输入 Tavily API 密钥'" />
        <p v-if="assistant.tavilyError" role="alert" class="text-sm text-destructive">{{ assistant.tavilyError }}</p>
        <div class="flex gap-2">
          <Button type="submit" size="sm" :disabled="savingKey || !tavilyKey.trim()">保存密钥</Button>
          <Button v-if="assistant.tavilyKeySaved" type="button" variant="ghost" size="sm" :disabled="savingKey" @click="saveKey('')">清除已保存密钥</Button>
        </div>
      </form>
    </template>
  </section>
</template>
