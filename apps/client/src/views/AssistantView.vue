<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ArrowDownIcon, ArrowUpIcon, LoaderCircleIcon, MessageCircleIcon, PlusIcon, Settings2Icon, SquareIcon } from '@lucide/vue'
import { getToolName, isToolUIPart } from 'ai'
import AssistantActionCard from '@/components/assistant/AssistantActionCard.vue'
import AssistantModelForm from '@/components/assistant/AssistantModelForm.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useManagerStore } from '@/stores/manager'

const assistant = useAssistantStore()
const manager = useManagerStore()
const scroll = ref<HTMLElement>()
const modelForm = ref<HTMLElement>()
const atEnd = ref(true)
const configuring = ref(false)
const newChatOpen = ref(false)
const modelChange = ref<{ previousModel: string; model: string }>()
const canRecover = computed(() => !!manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT'))
const showModelForm = computed(() => assistant.model && (!assistant.model.configured || configuring.value))

function updateScroll() {
  const view = scroll.value
  atEnd.value = !view || view.scrollHeight - view.clientHeight - view.scrollTop <= 80
}

function scrollToLatest() {
  if (scroll.value) scroll.value.scrollTop = scroll.value.scrollHeight
  atEnd.value = true
}

async function send() {
  atEnd.value = true
  await assistant.send()
  await nextTick()
  if (atEnd.value) scrollToLatest()
}

function openNewChat() {
  if (assistant.busy || (!assistant.messages.length && !assistant.localIds.length)) return
  newChatOpen.value = true
}

function startNewChat() {
  newChatOpen.value = false
  assistant.reset()
}

async function closeModelForm() {
  configuring.value = false
  await nextTick()
  scrollToLatest()
}

function handleModelConfigured(change: { previousModel?: string; model: string }) {
  if (!change.previousModel || change.previousModel === change.model) return
  if (!assistant.messages.length && !assistant.localIds.length) return
  modelChange.value = { previousModel: change.previousModel, model: change.model }
}

function continueModelChange() {
  modelChange.value = undefined
}

function startModelChangeConversation() {
  modelChange.value = undefined
  assistant.reset()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!showModelForm.value) void send()
}

watch(() => [assistant.messages, ...Object.values(assistant.cards)], () => {
  if (atEnd.value) scrollToLatest()
}, { flush: 'post' })
watch(showModelForm, async visible => {
  if (!visible) return
  await nextTick()
  modelForm.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
})
onMounted(() => {
  void assistant.connect()
  scrollToLatest()
})
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" aria-label="MultiAWE 助手对话">
    <div v-if="desktop" class="flex shrink-0 justify-end gap-1 border-b px-3 py-1.5">
      <Button
        variant="ghost" size="sm" :disabled="!assistant.model || assistant.busy"
        :aria-expanded="!!showModelForm" @click="configuring = !configuring"
      >
        <Settings2Icon data-icon="inline-start" /> 模型
      </Button>
      <Button
        variant="ghost" size="sm" :disabled="assistant.busy || (!assistant.messages.length && !assistant.localIds.length)"
        @click="openNewChat"
      >
        <PlusIcon data-icon="inline-start" /> 新对话
      </Button>
    </div>

    <div ref="scroll" class="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]" @scroll.passive="updateScroll">
      <div class="mx-auto flex min-h-full max-w-3xl flex-col gap-4 px-4 py-5 sm:px-6">
        <Alert v-if="canRecover" variant="destructive">
          <AlertTitle>配置读取失败</AlertTitle>
          <AlertDescription class="flex flex-col gap-2">
            <p class="break-words">{{ manager.error }}</p>
            <div class="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" :disabled="assistant.busy || manager.loading" @click="assistant.localAction('refresh')">重新读取</Button>
              <Button
                v-if="manager.backupAvailable" type="button" variant="outline" size="sm"
                :disabled="assistant.busy || manager.loading" @click="assistant.localAction('restoreConfig')"
              >从备份恢复</Button>
            </div>
          </AlertDescription>
        </Alert>

        <Empty v-if="!desktop" class="m-auto">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessageCircleIcon /></EmptyMedia>
            <EmptyTitle>请在桌面应用中打开助手</EmptyTitle>
            <EmptyDescription>助手使用本机实例、设置和托盘会话。</EmptyDescription>
          </EmptyHeader>
        </Empty>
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
        <div v-else-if="showModelForm && assistant.model" ref="modelForm">
          <AssistantModelForm
            :key="assistant.model.model" :model="assistant.model.model" :provider-id="assistant.model.providerId"
            :model-id="assistant.model.modelId" :url="assistant.model.baseUrl" :api="assistant.model.api" :can-cancel="assistant.model.configured"
            :profile-id="assistant.model.profileId" :profile-name="assistant.model.profileName"
            :temperature="assistant.model.temperature" :max-output-tokens="assistant.model.maxOutputTokens"
            :top-p="assistant.model.topP" :top-k="assistant.model.topK"
            :presence-penalty="assistant.model.presencePenalty" :frequency-penalty="assistant.model.frequencyPenalty"
            :stop-sequences="assistant.model.stopSequences" :seed="assistant.model.seed"
            :timeout-ms="assistant.model.timeoutMs" :max-steps="assistant.model.maxSteps" :max-retries="assistant.model.maxRetries"
            @close="closeModelForm" @configured="handleModelConfigured"
          />
        </div>
        <Empty v-else-if="assistant.model?.configured && !assistant.messages.length && !assistant.localIds.length && !canRecover" class="m-auto">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessageCircleIcon /></EmptyMedia>
            <EmptyTitle>你想让助手做什么？</EmptyTitle>
            <EmptyDescription>可以从「查看运行中的实例」或「导出 B 的登录状态」开始。</EmptyDescription>
          </EmptyHeader>
        </Empty>

        <div v-if="assistant.messages.length" class="flex flex-col gap-5" role="log" aria-label="聊天记录" :aria-busy="assistant.generating">
          <article
            v-for="message in assistant.messages" :key="message.id"
            class="flex min-w-0 flex-col gap-2"
            :class="message.role === 'user' ? 'max-w-[85%] self-end rounded-xl bg-muted px-3 py-2' : 'self-stretch'"
          >
            <span class="sr-only">{{ message.role === 'user' ? '你' : '助手' }}</span>
            <template v-for="(part, index) in message.parts" :key="`${message.id}-${index}`">
              <p v-if="part.type === 'text'" class="break-words whitespace-pre-wrap text-sm leading-relaxed">{{ part.text }}</p>
              <template v-else-if="isToolUIPart(part) && getToolName(part) === 'multiAwe'">
                <AssistantActionCard
                  v-if="assistant.cards[part.toolCallId]"
                  v-bind="assistant.cards[part.toolCallId]"
                  @submit="assistant.submit(part.toolCallId, $event)" @cancel="assistant.cancel(part.toolCallId)"
                />
                <p v-else-if="assistant.generating && (part.state === 'input-streaming' || part.state === 'input-available')" class="text-sm text-muted-foreground" role="status">
                  正在准备操作…
                </p>
              </template>
            </template>
          </article>
        </div>

        <div v-if="assistant.localIds.length" class="flex flex-col gap-3">
          <AssistantActionCard
            v-for="id in assistant.localIds" :key="id" v-bind="assistant.cards[id] ?? {}"
            @submit="assistant.submit(id, $event)" @cancel="assistant.cancel(id)"
          />
        </div>

        <Alert v-if="assistant.error" variant="destructive">
          <AlertTitle>助手未能完成回复</AlertTitle>
          <AlertDescription class="flex flex-col items-start gap-2">
            <p class="break-words">{{ assistant.error.message }}</p>
            <Button variant="outline" size="sm" :disabled="assistant.busy || assistant.connecting" @click="assistant.retry()">重试回复</Button>
          </AlertDescription>
        </Alert>
      </div>
    </div>

    <div v-if="desktop" class="shrink-0 border-t bg-background px-4 py-3 sm:px-6">
      <div class="mx-auto max-w-3xl">
        <div v-if="!atEnd" class="mb-2 flex justify-center">
          <Button variant="outline" size="sm" @click="scrollToLatest()"><ArrowDownIcon data-icon="inline-start" /> 跳到最新消息</Button>
        </div>
        <form @submit.prevent="send()">
          <InputGroup class="items-end">
            <InputGroupTextarea
              aria-label="发给助手的指令" class="max-h-40 min-h-12 resize-none"
              :placeholder="assistant.hasPendingAction ? '请先完成对话中的操作' : '发给助手的指令'"
              :model-value="assistant.draft" :disabled="!assistant.model?.configured || !!showModelForm"
              @update:model-value="(value: unknown) => { assistant.draft = String(value) }" @keydown="handleKeydown"
            />
            <InputGroupAddon align="inline-end" class="self-end">
              <InputGroupButton
                v-if="assistant.generating" type="button" variant="outline" size="icon-sm" aria-label="停止生成"
                @click="assistant.stop()"
              ><SquareIcon /></InputGroupButton>
              <InputGroupButton
                v-else type="submit" variant="default" size="icon-sm" aria-label="发送"
                :disabled="!assistant.model?.configured || !!showModelForm || assistant.busy || !assistant.draft.trim()"
              ><ArrowUpIcon /></InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      </div>
    </div>

    <AlertDialog v-model:open="newChatOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>开始新对话？</AlertDialogTitle>
          <AlertDialogDescription>当前对话、操作卡和草稿会被清除。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction @click="startNewChat">开始新对话</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog :open="!!modelChange" @update:open="value => { if (!value) continueModelChange() }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>模型已切换</AlertDialogTitle>
          <AlertDialogDescription>
            已从 {{ modelChange?.previousModel }} 切换到 {{ modelChange?.model }}。
            当前对话中的消息和操作结果会在继续发送时交给新模型。你可以保留当前对话，或开启新对话。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel @click="continueModelChange">继续当前对话</AlertDialogCancel>
          <AlertDialogAction @click="startModelChangeConversation">开启新对话</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>
