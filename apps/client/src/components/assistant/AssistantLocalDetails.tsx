import { useEffect, useState } from 'react'
import { homeDir, resolve } from '@tauri-apps/api/path'
import { operationPath, type LocalComputerInput } from '@multi-awe/shared/assistant-local'

const fields: Record<string, string> = {
  pattern: '匹配模式', replacement: '替换内容', old_string: '原文本', new_string: '新文本', replace_all: '替换全部匹配',
  patch: '完整补丁', recursive: '递归', pid: '进程 ID', wait: '等待进程退出', tail: '返回末尾行数',
  maxDepth: '最大深度', showHidden: '显示隐藏文件', dirsOnly: '仅列出目录', exclude: '排除模式', extension: '扩展名',
  respectGitignore: '遵循 .gitignore', contextLines: '上下文行数', maxCount: '每个文件的最大匹配数',
  caseSensitive: '区分大小写', includeHidden: '包含隐藏文件', transform: '代码变换', targetName: '目标名称',
  newName: '新名称', importSpec: '导入声明',
}
function formatArgument(value: unknown) {
  if (typeof value === 'boolean') return value ? '是' : '否'
  return typeof value === 'string' && value.length ? value : JSON.stringify(value, null, 2)
}

export default function AssistantLocalDetails({ input }: { input: LocalComputerInput }) {
  const path = operationPath(input)
  const resolvedPath = input.action === 'agentTool' ? undefined : input.resolvedPath
  const [legacyPath, setLegacyPath] = useState<{ original: string; full: string }>()
  useEffect(() => {
    if (!path || resolvedPath) return
    let active = true
    // Older conversations only stored paths relative to the user's home.
    void homeDir().then(home => resolve(home, path)).then(full => {
      if (active && full !== path) setLegacyPath({ original: path, full })
    }).catch(() => {})
    return () => { active = false }
  }, [path, resolvedPath])
  const full = resolvedPath ?? (legacyPath?.original === path ? legacyPath?.full : undefined)
  const args = input.action === 'agentTool' ? Object.entries(input.args) :
    input.action === 'workspaceTool' ? Object.entries(input.args).filter(([key]) => key !== 'path') : []
  const binary = input.action === 'writeFile' && input.encoding === 'base64'
  const pre = 'max-h-80 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap break-all'
  return <dl className="flex min-w-0 flex-col gap-3 text-sm [&_dt]:text-muted-foreground">
    {input.action === 'runCommand' && <div><dt>命令解释器</dt><dd>{input.shell === 'cmd' ? 'CMD' : 'PowerShell'}</dd></div>}
    {path && <div>
      <dt>{input.action === 'runCommand' ? '工作目录' : input.action === 'workspaceTool' && input.tool === 'apply_patch' ? '补丁根目录' : '路径'}</dt>
      <dd className="break-all whitespace-pre-wrap font-mono">{path}</dd>
      {full ? <dd className="break-all whitespace-pre-wrap font-mono">{full}</dd> :
        !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path) && <dd className="text-muted-foreground">相对路径从 Windows 用户主目录开始。</dd>}
    </div>}
    {input.action === 'readFile' && input.encoding && <div><dt>读取格式</dt><dd>{input.encoding}</dd></div>}
    {input.action === 'readFile' && (input.offset != null || input.limit != null || input.showLineNumbers != null) &&
      <div><dt>读取范围</dt><dd>从第 {input.offset ?? 1} 行开始{input.limit != null && '，最多 ' + input.limit + ' 行'}{input.showLineNumbers && '，显示行号'}</dd></div>}
    {input.action === 'runCommand' && (input.timeout != null || input.tail != null || input.background) &&
      <div><dt>执行选项</dt><dd>{input.background ? '后台' : '前台'}{input.timeout != null ? '，超时 ' + input.timeout + ' 秒' : input.background ? '' : '，超时 30 秒'}{input.tail != null && '，保留末尾 ' + input.tail + ' 行'}</dd></div>}
    {args.map(([key, value]) => <div key={key}><dt>{fields[key] ?? key}</dt><dd><pre className={pre}>{formatArgument(value)}</pre></dd></div>)}
    {(input.action === 'writeFile' || input.action === 'runCommand') && <div>
      <dt>{input.action === 'runCommand' ? '完整命令' : binary ? '写入内容（Base64，解码后写入）' : '写入内容'}</dt>
      {input.action === 'writeFile' && !input.content.length ? <dd>将写入空文件（0 字节）。</dd> : <dd>
        <pre className={pre}>{input.action === 'writeFile' ? input.content : input.command}</pre>
        {input.action === 'writeFile' && !binary && !input.content.trim() &&
          <p className="text-muted-foreground">仅含空白字符。转义表示 <code>{JSON.stringify(input.content)}</code></p>}
      </dd>}
    </div>}
  </dl>
}
