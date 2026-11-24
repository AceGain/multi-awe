<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { homeDir, resolve } from '@tauri-apps/api/path'
import { operationPath, type LocalComputerInput } from '@multi-awe/shared/assistant-local'

const props = defineProps<{ input: LocalComputerInput }>()
const path = computed(() => operationPath(props.input))
const resolvedPath = computed(() => props.input.action === 'agentTool' ? undefined : props.input.resolvedPath)
const binary = computed(() => (props.input.action === 'writeFile' || props.input.action === 'readFile') && props.input.encoding === 'base64')
const fields: Record<string, string> = {
  pattern: '匹配模式', replacement: '替换内容', old_string: '原文本', new_string: '新文本', replace_all: '替换全部匹配',
  patch: '完整补丁', recursive: '递归', pid: '进程 ID', wait: '等待进程退出', tail: '返回末尾行数',
  maxDepth: '最大深度', showHidden: '显示隐藏文件', dirsOnly: '仅列出目录', exclude: '排除模式', extension: '扩展名',
  respectGitignore: '遵循 .gitignore', contextLines: '上下文行数', maxCount: '每个文件的最大匹配数',
  caseSensitive: '区分大小写', includeHidden: '包含隐藏文件', transform: '代码变换', targetName: '目标名称',
  newName: '新名称', importSpec: '导入声明',
}
const nativeArgs = computed(() => props.input.action === 'agentTool' ? Object.entries(props.input.args)
  : props.input.action === 'workspaceTool' ? Object.entries(props.input.args).filter(([key]) => key !== 'path') : [])
function formatArgument(value: unknown) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  return typeof value === 'string' && value.length ? value : JSON.stringify(value, null, 2)
}
const resolved = ref('')
watch([path, resolvedPath], async ([value, absolute], _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  resolved.value = absolute ?? ''
  if (!value || absolute) return
  try {
    // Older conversations stored only the original path, relative to the user's home.
    const full = await resolve(await homeDir(), value)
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
    <div v-if="path">
      <dt class="text-muted-foreground">{{ input.action === 'runCommand' ? '工作目录' : input.action === 'workspaceTool' && input.tool === 'apply_patch' ? '补丁根目录' : '路径' }}</dt>
      <dd class="break-all whitespace-pre-wrap font-mono">{{ path }}</dd>
      <dd v-if="resolved" class="break-all whitespace-pre-wrap font-mono">{{ resolved }}</dd>
      <dd v-else-if="path && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)" class="text-muted-foreground">相对路径从 Windows 用户主目录开始。</dd>
    </div>
    <div v-if="input.action === 'readFile' && input.encoding">
      <dt class="text-muted-foreground">读取格式</dt>
      <dd>{{ input.encoding }}</dd>
    </div>
    <div v-if="input.action === 'readFile' && (input.offset != null || input.limit != null || input.showLineNumbers != null)">
      <dt class="text-muted-foreground">读取范围</dt>
      <dd>从第 {{ input.offset ?? 1 }} 行开始{{ input.limit != null ? '，最多 ' + input.limit + ' 行' : '' }}{{ input.showLineNumbers ? '，显示行号' : '' }}</dd>
    </div>
    <div v-if="input.action === 'runCommand' && (input.timeout != null || input.tail != null || input.background)">
      <dt class="text-muted-foreground">执行选项</dt>
      <dd>{{ input.background ? '后台' : '前台' }}{{ input.timeout != null ? '，超时 ' + input.timeout + ' 秒' : input.background ? '' : '，超时 30 秒' }}{{ input.tail != null ? '，保留末尾 ' + input.tail + ' 行' : '' }}</dd>
    </div>
    <div v-for="[key, value] in nativeArgs" :key="key">
      <dt class="text-muted-foreground">{{ fields[key] ?? key }}</dt>
      <dd><pre class="max-h-80 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap break-all">{{ formatArgument(value) }}</pre></dd>
    </div>
    <div v-if="input.action === 'writeFile' || input.action === 'runCommand'">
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
