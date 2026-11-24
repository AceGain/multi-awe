import type { LocalComputerInput, WorkspaceToolName } from '@multi-awe/shared/assistant-local'

const titles: Record<WorkspaceToolName, string> = {
  list_files: '列出目录', file_stat: '查看文件属性', grep: '搜索文件内容', edit_file: '替换文件文本',
  delete: '删除文件或目录', mkdir: '创建目录', ast_edit: '编辑代码结构', apply_patch: '应用补丁',
  get_process_output: '读取后台进程输出', kill_process: '停止后台进程',
}

export function operationTitle(input: LocalComputerInput) {
  if (input.action === 'agentTool') return { ask_user: '向你提问', web_fetch: '读取网页', web_search: '使用 Tavily 搜索网页', multiAwe: '执行实例管理操作',
    skill: '加载技能', skill_search: '搜索技能资料', skill_read: '读取技能资料' }[input.tool]
  if (input.action === 'readFile') return '读取文件'
  if (input.action === 'writeFile') return '写入文件'
  if (input.action === 'runCommand') return (input.background ? '后台运行 ' : '运行 ') + (input.shell === 'cmd' ? 'CMD' : 'PowerShell') + ' 命令'
  if (input.tool === 'delete' && input.args.recursive) return '递归删除目录及内容'
  return titles[input.tool]
}

export function operationPath(input: LocalComputerInput) {
  if (input.action === 'agentTool') return
  if (input.action === 'runCommand') return input.cwd ?? '.'
  if (input.action !== 'workspaceTool') return input.path
  if (typeof input.args.path === 'string') return input.args.path
  if (['list_files', 'grep', 'apply_patch'].includes(input.tool)) return '.'
}

export function operationTarget(input: LocalComputerInput) {
  if (input.action === 'agentTool') {
    const args = input.args
    if (input.tool === 'multiAwe') return [args.action, args.target].filter(Boolean).join(' · ')
    return String(args.question ?? args.url ?? args.query ?? args.skillName ?? args.name ?? args.path ?? '')
  }
  if (input.action === 'runCommand') return input.command
  if (input.action !== 'workspaceTool') return input.path
  if (input.tool === 'get_process_output' || input.tool === 'kill_process') return 'PID ' + input.args.pid
  if (input.tool === 'apply_patch') return String(input.args.patch ?? '')
  if (input.tool === 'grep') return String(input.args.pattern ?? '') + ' · ' + (operationPath(input) ?? '.')
  return operationPath(input) ?? ''
}
