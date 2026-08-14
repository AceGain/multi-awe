<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { homeDir, resolve } from '@tauri-apps/api/path'
import type { LocalComputerInput } from '@multi-awe/shared/assistant-local'

const props = defineProps<{ input: LocalComputerInput }>()
const path = computed(() => props.input.action === 'runCommand' ? props.input.cwd : props.input.path)
const binary = computed(() => props.input.action !== 'runCommand' && props.input.encoding === 'base64')
const resolved = ref('')
watch(path, async (value, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  resolved.value = ''
  try {
    const directory = await homeDir()
    const full = value ? await resolve(directory, value) : directory
    if (active && full !== value) resolved.value = full
  } catch { /* The original input stays visible if the desktop path API is unavailable. */ }
}, { immediate: true })
</script>

<template>
  <dl class="flex min-w-0 flex-col gap-3 text-sm">
    <div v-if="input.action === 'runCommand'">
      <dt class="text-muted-foreground">命令解释器</dt>
      <dd>{{ input.shell === 'cmd' ? 'CMD' : 'PowerShell' }}</dd>
    </div>
    <div>
      <dt class="text-muted-foreground">{{ input.action === 'runCommand' ? '工作目录' : '文件路径' }}</dt>
      <dd class="break-all whitespace-pre-wrap font-mono">{{ path ?? '用户主目录' }}</dd>
      <dd v-if="resolved" class="break-all whitespace-pre-wrap font-mono">{{ resolved }}</dd>
      <dd v-else-if="path && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)" class="text-muted-foreground">相对路径从 Windows 用户主目录开始。</dd>
    </div>
    <div v-if="input.action === 'readFile' && binary">
      <dt class="text-muted-foreground">读取格式</dt>
      <dd>原始文件字节，以 Base64 返回。</dd>
    </div>
    <div v-if="input.action !== 'readFile'">
      <dt v-if="input.action === 'writeFile'" class="text-muted-foreground">{{ binary ? '写入内容（Base64，解码后写入）' : '写入内容' }}</dt>
      <dt v-else class="text-muted-foreground">完整命令</dt>
      <dd v-if="input.action === 'writeFile' && !input.content.length">将写入空文件（0 字节）。</dd>
      <dd v-else>
        <pre class="max-h-80 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap break-all">{{ input.action === 'writeFile' ? input.content : input.command }}</pre>
        <p v-if="input.action === 'writeFile' && !binary && !input.content.trim()" class="text-muted-foreground">
          仅含空白字符。转义表示 <code class="whitespace-pre-wrap">{{ JSON.stringify(input.content) }}</code>
        </p>
      </dd>
    </div>
  </dl>
</template>
