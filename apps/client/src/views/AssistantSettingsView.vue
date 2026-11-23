<script setup lang="ts">
import { onMounted } from 'vue'
import { LoaderCircleIcon } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import AssistantModelForm from '@/components/assistant/AssistantModelForm.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'

const assistant = useAssistantStore()

onMounted(() => { void assistant.connect() })
</script>

<template>
  <section aria-labelledby="assistant-settings-title" class="flex w-full min-w-0 flex-col gap-4">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="assistant-settings-title" class="text-lg font-semibold">AI 供应商</h2>
      <Button v-if="assistant.model?.configured" as-child variant="outline" size="sm">
        <RouterLink :to="{ name: 'assistant' }">打开助手</RouterLink>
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
    <AssistantModelForm v-else-if="assistant.model" :settings="assistant.model" />
  </section>
</template>
