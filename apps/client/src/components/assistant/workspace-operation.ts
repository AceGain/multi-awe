import { operationPath, type LocalComputerInput, type WorkspaceToolName } from '@multi-awe/shared/assistant-local'
import { translate, type MessageKey, type Translate } from '@/i18n'

const titles: Record<WorkspaceToolName, MessageKey> = {
  list_files: 'localOperation.list', file_stat: 'localOperation.stat', grep: 'localOperation.find', edit_file: 'localOperation.replace',
  delete: 'localOperation.remove', mkdir: 'localOperation.mkdir', ast_edit: 'localOperation.edit', apply_patch: 'localOperation.patch',
  get_process_output: 'localOperation.poll', kill_process: 'localOperation.stop',
}

export function operationTitle(input: LocalComputerInput, t: Translate = translate) {
  if (input.action === 'agentTool') return { ask_user: t('localOperation.ask'), web_fetch: t('localOperation.fetch'), web_search: t('localOperation.search'), multiAwe: t('localOperation.desktopAction'),
    skill: t('localOperation.loadSkill'), skill_search: t('localOperation.searchSkill'), skill_read: t('localOperation.readSkill') }[input.tool]
  if (input.action === 'readFile') return t('localOperation.read')
  if (input.action === 'writeFile') return t('localOperation.write')
  if (input.action === 'runCommand') return t(input.background ? 'localOperation.backgroundCommand' : 'localOperation.command', {
    shell: input.shell === 'cmd' ? 'CMD' : 'PowerShell',
  })
  if (input.tool === 'delete' && input.args.recursive) return t('localOperation.removeTree')
  return t(titles[input.tool])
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
