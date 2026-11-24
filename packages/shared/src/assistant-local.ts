import * as v from 'valibot'

const path = v.pipe(v.string(), v.nonEmpty())
const resolvedPath = v.optional(path)
const encoding = v.optional(v.literal('base64'))
export const additionalWorkspaceTools = [
  'list_files', 'file_stat', 'grep', 'edit_file', 'delete', 'mkdir', 'ast_edit', 'apply_patch', 'get_process_output', 'kill_process',
] as const
export type WorkspaceToolName = typeof additionalWorkspaceTools[number]
export const agentToolNames = ['multiAwe', 'ask_user', 'web_fetch', 'web_search', 'skill', 'skill_search', 'skill_read'] as const
export const questionSchema = v.object({
  question: v.pipe(v.string(), v.nonEmpty()),
  options: v.optional(v.array(v.object({ label: v.string(), description: v.optional(v.string()) }))),
  selectionMode: v.optional(v.picklist(['single_select', 'multi_select'])),
})
export type AssistantQuestion = v.InferOutput<typeof questionSchema>
export const isAssistantQuestion = (value: unknown): value is AssistantQuestion => v.is(questionSchema, value)

export const localComputerInputSchema = v.variant('action', [
  v.strictObject({
    action: v.literal('readFile'), path, resolvedPath, encoding: v.optional(v.picklist(['utf-8', 'utf8', 'base64', 'binary', 'hex'])),
    offset: v.optional(v.number()), limit: v.optional(v.number()), showLineNumbers: v.optional(v.boolean()),
  }),
  v.strictObject({ action: v.literal('writeFile'), path, resolvedPath, encoding, content: v.string(), overwrite: v.optional(v.boolean()) }),
  v.strictObject({
    action: v.literal('runCommand'),
    shell: v.picklist(['cmd', 'powershell']),
    command: v.pipe(v.string(), v.nonEmpty()),
    cwd: v.optional(path), resolvedPath, timeout: v.optional(v.number()), tail: v.optional(v.number()), background: v.optional(v.boolean()),
  }),
  // Preserve Mastra's native arguments on approval cards and in saved chats.
  v.strictObject({
    action: v.literal('workspaceTool'), tool: v.picklist(additionalWorkspaceTools), args: v.record(v.string(), v.unknown()), resolvedPath,
  }),
  v.strictObject({
    action: v.literal('agentTool'), tool: v.picklist(agentToolNames), args: v.record(v.string(), v.unknown()),
  }),
])

export type LocalComputerInput = v.InferOutput<typeof localComputerInputSchema>

export function isLocalComputerInput(input: unknown): input is LocalComputerInput {
  return v.is(localComputerInputSchema, input)
}

export function operationPath(input: LocalComputerInput) {
  if (input.action === 'agentTool') return
  if (input.action === 'runCommand') return input.cwd ?? '.'
  if (input.action !== 'workspaceTool') return input.path
  if (typeof input.args.path === 'string') return input.args.path
  if (['list_files', 'grep', 'apply_patch'].includes(input.tool)) return '.'
}
