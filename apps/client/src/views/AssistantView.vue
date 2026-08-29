<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useElementSize, useResizeObserver } from '@vueuse/core'
import { ArrowDownIcon, ChevronRightIcon, PlusIcon, Settings2Icon, SparklesIcon } from '@lucide/vue'
import AssistantAttachmentChip from '@/components/assistant/AssistantAttachmentChip.vue'
import AssistantComposer from '@/components/assistant/AssistantComposer.vue'
import AssistantActionCard from '@/components/assistant/AssistantActionCard.vue'
import AssistantApprovalPrompt from '@/components/assistant/AssistantApprovalPrompt.vue'
import AssistantResponse from '@/components/assistant/AssistantResponse.vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import type { Message } from '@/services/assistant-conversation'
import { desktop } from '@/services/native'
import { useAssistantStore } from '@/stores/assistant'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'

const assistant = useAssistantStore()
const manager = useManagerStore()
const settings = useSettingsDialogStore()
const scroll = ref<HTMLElement>()
const content = ref<HTMLElement>()
const composer = ref<HTMLElement>()
const { height: composerHeight } = useElementSize(composer, { width: 0, height: 0 }, { box: 'border-box' })
const atEnd = ref(true)
const newChatOpen = ref(false)
const hasContent = computed(() => !!(assistant.messages.length || assistant.localIds.length || assistant.draft || assistant.attachments.length))
const canRecover = computed(() => !!manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT'))
const messageTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function replyDuration(start: number | undefined, end: number) {
  if (start === undefined || end < start) return
  const seconds = Math.floor((end - start) / 1000)
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0')
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

const messageGroups = computed(() => {
  const groups: Message[][] = []
  // Tool continuations can add several assistant messages within one reply.
  for (const message of assistant.messages) {
    const group = groups.at(-1)
    if (message.role === 'assistant' && group?.[0]?.role === 'assistant') group.push(message)
    else groups.push([message])
  }
  return groups.map(messages => {
    const { id, role, createdAt } = messages[0]!
    const timestamp = role === 'user' ? createdAt : messages.at(-1)!.endedAt
    const time = timestamp == null ? timestamp : {
      iso: new Date(timestamp).toISOString(),
      label: messageTimeFormat.format(timestamp),
      duration: role === 'assistant' ? replyDuration(createdAt, timestamp) : undefined,
    }
    return { id, role, messages, time }
  })
})
const approval = computed(() => {
  for (const [id, card] of Object.entries(assistant.cards)) {
    if (card.busy) continue
    if (card.local && !card.plan) return { id, local: card.local, error: card.error }
    if (card.plan?.kind === 'form' && !card.plan.fields.length) return { id, plan: card.plan, error: card.error }
  }
})
const inlineLocalIds = computed(() => assistant.localIds.filter(id => id !== approval.value?.id))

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
  if (assistant.busy || !hasContent.value) return
  newChatOpen.value = true
}

function startNewChat() {
  newChatOpen.value = false
  assistant.reset()
}

function continueModelChange() {
  assistant.modelChange = undefined
}

useResizeObserver(content, () => {
  if (atEnd.value) scrollToLatest()
})
onMounted(() => {
  void assistant.connect()
  scrollToLatest()
})
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="MultiAWE 助手对话">
    <Teleport v-if="desktop" to="#page-actions">
      <Button
        type="button" variant="ghost" size="sm" class="workspace-action"
        aria-label="AI 供应商" title="AI 供应商" aria-haspopup="dialog" @click="settings.showProvider()"
      >
        <Settings2Icon data-icon="inline-start" /> <span class="action-label">AI 供应商</span>
      </Button>
      <Button
        variant="ghost" size="sm" class="workspace-action" aria-label="新对话" title="新对话" :disabled="!assistant.sessionReady || assistant.busy || !hasContent"
        @click="openNewChat"
      >
        <PlusIcon data-icon="inline-start" /> <span class="action-label">新对话</span>
      </Button>
    </Teleport>

    <div ref="scroll" class="min-h-0 flex-1 overflow-y-auto overscroll-contain [--composer-gap:48px] [scrollbar-gutter:stable_both-edges]"
      :style="{ scrollPaddingBottom: `calc(${composerHeight}px + var(--composer-gap))` }" @scroll.passive="updateScroll"
    >
      <div ref="content" class="mx-auto flex min-h-full w-full max-w-3xl flex-col px-3 sm:px-5">
        <div class="flex min-w-0 flex-1 flex-col gap-4 pt-5 sm:pt-8" :class="messageGroups.length ? 'pb-(--composer-gap)' : 'pb-6'">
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
              <EmptyMedia variant="icon"><SparklesIcon /></EmptyMedia>
              <EmptyTitle>请在桌面应用中打开助手</EmptyTitle>
              <EmptyDescription>助手使用本机实例、设置和托盘会话。</EmptyDescription>
            </EmptyHeader>
          </Empty>
          <Alert v-else-if="assistant.sessionLoadError" variant="destructive">
            <AlertTitle>无法读取本机对话</AlertTitle>
            <AlertDescription class="flex flex-col items-start gap-2">
              <p class="break-words">{{ assistant.sessionLoadError }}</p>
              <Button variant="outline" size="sm" @click="assistant.connect(true)">重新读取</Button>
            </AlertDescription>
          </Alert>
          <Alert v-else-if="assistant.providerRestoreError || (assistant.connectionError && !assistant.pending)" variant="destructive">
            <AlertTitle>{{ assistant.providerRestoreError ? '无法恢复 AI 供应商配置' : '无法连接助手服务' }}</AlertTitle>
            <AlertDescription class="flex flex-col items-start gap-2">
              <p class="break-words">{{ assistant.providerRestoreError || assistant.connectionError }}</p>
              <div class="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" @click="assistant.connect(true)">
                  {{ assistant.providerRestoreError ? '重新读取' : '重新连接' }}
                </Button>
                <Button v-if="assistant.providerRestoreError" variant="outline" size="sm" aria-haspopup="dialog" @click="settings.showProvider()">
                  编辑 AI 供应商
                </Button>
              </div>
            </AlertDescription>
          </Alert>
          <Empty v-else-if="!assistant.connecting && !assistant.savedProfile && assistant.model?.configured === false" class="m-auto">
            <EmptyHeader>
              <EmptyMedia variant="icon"><Settings2Icon /></EmptyMedia>
              <EmptyTitle>尚未配置 AI 供应商</EmptyTitle>
              <EmptyDescription>配置供应商、模型和 API 密钥后，即可开始对话。</EmptyDescription>
            </EmptyHeader>
            <Button type="button" size="sm" aria-haspopup="dialog" @click="settings.showProvider()">配置 AI 供应商</Button>
          </Empty>
          <Empty v-else-if="assistant.sessionReady && !assistant.messages.length && !assistant.localIds.length && !canRecover" class="m-auto">
            <EmptyHeader>
              <EmptyMedia variant="icon"><SparklesIcon /></EmptyMedia>
              <EmptyTitle>你想让助手做什么？</EmptyTitle>
              <EmptyDescription>可以从「查看运行中的实例」或「导出 B 的登录状态」开始。</EmptyDescription>
            </EmptyHeader>
          </Empty>

          <div v-if="messageGroups.length" class="mt-auto flex flex-col gap-5.5 select-text" role="log" aria-label="聊天记录" :aria-busy="assistant.generating">
            <article
              v-for="group in messageGroups" :key="group.id" :data-role="group.role"
              class="message-turn group/turn relative flex min-w-0 flex-col"
              :class="group.role === 'user' ? 'max-w-[85%] self-end gap-2 rounded-[0.5rem] bg-muted px-3.5 py-2' : 'assistant-turn self-stretch'"
            >
              <span class="sr-only">{{ group.role === 'user' ? '你' : '助手' }}</span>
              <template v-for="message in group.messages" :key="message.id">
                <template v-for="(part, index) in message.parts" :key="index">
                  <div v-if="part.type === 'text' && message.role === 'assistant' && part.text.trim()" data-part="text">
                    <AssistantResponse :text="part.text"
                      :streaming="assistant.generating && assistant.pending?.responseId === message.id && index === message.parts.length - 1" />
                  </div>
                  <p v-else-if="part.type === 'text' && message.role === 'user'" class="break-words whitespace-pre-wrap text-sm leading-relaxed">{{ part.text }}</p>
                  <Collapsible v-else-if="part.type === 'reasoning-summary' && part.text.trim()" class="flex min-w-0 flex-col" data-part="activity">
                    <CollapsibleTrigger class="group flex min-h-7 items-center gap-2 self-start py-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                      {{ part.kind === 'thinking' ? '思考内容' : '思考摘要' }}
                      <ChevronRightIcon class="size-3.5 shrink-0 group-data-[state=open]:rotate-90" aria-hidden="true" />
                    </CollapsibleTrigger>
                    <CollapsibleContent class="my-1 ms-2 border-s ps-4 text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{{ part.text }}</CollapsibleContent>
                  </Collapsible>
                  <AssistantAttachmentChip v-else-if="part.type === 'attachment'" :file="part.file" data-part="attachment" />
                  <div v-else-if="part.type === 'tool' && part.toolCallId !== approval?.id && (assistant.cards[part.toolCallId] || assistant.generating)" data-part="activity">
                    <AssistantActionCard
                      v-if="assistant.cards[part.toolCallId]"
                      v-bind="assistant.cards[part.toolCallId]"
                      @submit="assistant.submit(part.toolCallId, $event)" @cancel="assistant.cancel(part.toolCallId)"
                    />
                    <p v-else class="flex min-h-7 items-center text-sm text-muted-foreground" role="status">正在准备操作…</p>
                  </div>
                </template>
              </template>
              <footer
                :tabindex="group.time === null ? undefined : 0"
                class="absolute top-full w-max pt-(--turn-detail-gap) text-xs/3.5 text-muted-foreground tabular-nums opacity-0 transition-opacity select-none group-hover/turn:opacity-100 group-has-focus-visible/turn:opacity-100 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
                :class="[group.role === 'user' ? 'end-0' : 'start-0', { invisible: group.time === null }]"
              >
                <template v-if="group.time">
                  <time :datetime="group.time.iso">{{ group.time.label }}</time>
                  <span v-if="group.time.duration"> · 用时 {{ group.time.duration }}</span>
                </template>
                <template v-else>时间未记录</template>
              </footer>
            </article>
          </div>

          <div v-if="inlineLocalIds.length" class="flex flex-col gap-3">
            <AssistantActionCard
              v-for="id in inlineLocalIds" :key="id" v-bind="assistant.cards[id] ?? {}"
              @submit="assistant.submit(id, $event)" @cancel="assistant.cancel(id)"
            />
          </div>

          <p v-if="assistant.waitingForRuntime" class="text-sm text-muted-foreground" role="status">正在准备本机助手服务…</p>
          <Alert v-if="assistant.error" variant="destructive">
            <AlertTitle>助手未能完成回复</AlertTitle>
            <AlertDescription class="flex flex-col items-start gap-2">
              <p class="break-words">{{ assistant.error.message }}</p>
              <div v-if="assistant.pending" class="flex gap-2">
                <Button variant="outline" size="sm" :disabled="assistant.busy || !!assistant.modelChange" @click="assistant.retry()">重试回复</Button>
                <Button v-if="assistant.pending.input.type === 'message'" variant="ghost" size="sm" :disabled="assistant.busy" @click="assistant.editFailedMessage()">返回编辑</Button>
              </div>
            </AlertDescription>
          </Alert>
        </div>

        <div v-if="desktop" ref="composer" class="pointer-events-none sticky bottom-0 shrink-0 bg-linear-to-b from-transparent to-background to-85% pb-3 sm:pb-4">
          <Button
            v-if="!atEnd" type="button" variant="outline" size="icon-sm"
            class="pointer-events-auto absolute bottom-full left-1/2 mb-2 -translate-x-1/2 rounded-full bg-background shadow-sm dark:bg-background"
            aria-label="跳到最新消息" title="跳到最新消息" @click="scrollToLatest()"
          ><ArrowDownIcon /></Button>
          <div class="pointer-events-auto">
            <AssistantApprovalPrompt
              v-if="approval" :key="approval.id" :request-id="approval.id" :local="approval.local" :plan="approval.plan" :error="approval.error"
              @allow="assistant.submit" @deny="assistant.cancel"
            />
            <AssistantComposer v-else @send="send" />
          </div>
        </div>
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

    <AlertDialog :open="!settings.open && !!assistant.modelChange" @update:open="value => { if (!value) continueModelChange() }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>模型已切换</AlertDialogTitle>
          <AlertDialogDescription>
            已从 {{ assistant.modelChange?.previousModel }} 切换到 {{ assistant.modelChange?.model }}。
            继续对话会将历史消息、附件和操作结果交给新模型。你也可以开启新对话。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel @click="continueModelChange">继续当前对话</AlertDialogCancel>
          <AlertDialogAction @click="assistant.reset(true)">开启新对话</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>

<style scoped>
.message-turn {
  --turn-detail-gap: calc(var(--text-sm) * 0.625);
  /* Reserve the absolute footer's top padding even before it appears. */
  margin-block-end: var(--turn-detail-gap);
}

/* Include the timestamp row in the last reply's height, even while streaming. */
.assistant-turn:last-child {
  margin-block-end: 0;
}

.assistant-turn:last-child > footer {
  position: static;
}

.assistant-turn:not(:has(> [data-part])) {
  display: none;
}

.assistant-turn > [data-part] + [data-part] {
  margin-block-start: calc(var(--spacing) * 2);
}

.assistant-turn > [data-part="activity"] + [data-part="activity"] {
  margin-block-start: var(--turn-detail-gap);
}

.assistant-turn > [data-part="activity"] + [data-part="text"],
.assistant-turn > [data-part="text"] + [data-part="activity"] {
  margin-block-start: calc(var(--text-sm) * 0.75);
}
</style>
