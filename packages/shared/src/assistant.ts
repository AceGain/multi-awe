import * as v from 'valibot'
import type { ProfileInput } from './generated/native'

type AssistantReasoningSettings = {
  provider: string
  modelId: string
  baseUrl?: string
  api?: 'chat' | 'responses' | 'anthropic-messages'
}

export function isAgnesThinkingChat({ modelId, baseUrl, api }: AssistantReasoningSettings) {
  return modelId.trim().toLowerCase() === 'agnes-3.0-flash' && !!baseUrl?.trim() && (api === 'chat' || api === undefined)
}

export function supportsAssistantReasoning({ provider, modelId, baseUrl, api }: AssistantReasoningSettings) {
  const model = modelId.trim().toLowerCase()
  const hasCustomUrl = !!baseUrl?.trim()
  if (api === 'anthropic-messages' || (!api && !hasCustomUrl && provider === 'anthropic')) {
    return /^claude-(?:opus-(?:4-[678]|5)|sonnet-(?:4-6|5)|haiku-5-5|fable-5)(?:-|$)/.test(model)
  }
  if ((api === 'responses' && (hasCustomUrl || provider === 'openai')) ||
      (!api && !hasCustomUrl && provider === 'openai')) {
    return (/^gpt-[56](?:\.\d+)?(?:-|$)/.test(model) && !/-(?:chat|pro)(?:-|$)/.test(model)) ||
      /^(?:o1|o3(?:-mini)?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/.test(model)
  }
  return false
}

export const assistantActions = [
  'listInstances', 'inspectInstance', 'readLogs', 'refresh',
  'getSettings', 'updateSettings', 'createInstance', 'editInstance', 'reorderInstances', 'removeInstance',
  'startInstance', 'focusInstance', 'stopInstance', 'forceStopInstance', 'restartInstance', 'applyAppearance',
  'checkProxy', 'createShortcut', 'openFolder', 'exportInstance', 'importInstance', 'restoreConfig',
  'listCodexChats', 'openCodexChat', 'newCodexChat', 'exitManager',
] as const

export type AssistantAction = (typeof assistantActions)[number]

export const desktopOperationSchema = v.strictObject({
  action: v.picklist(assistantActions),
  target: v.optional(v.strictObject({ id: v.pipe(v.string(), v.nonEmpty()), name: v.string() })),
  parameters: v.record(v.string(), v.unknown()),
})
export type DesktopOperation = v.InferOutput<typeof desktopOperationSchema>

export const assistantApprovalSchema = v.object({
  approved: v.boolean(),
  reason: v.pipe(v.string(), v.nonEmpty()),
  audit: v.optional(v.object({
    requestId: v.string(),
    decidedAt: v.number(),
    source: v.picklist(['reviewer', 'user', 'host']),
    confirmedAt: v.optional(v.number()),
    operation: v.optional(desktopOperationSchema),
  })),
})
export type AssistantApproval = v.InferOutput<typeof assistantApprovalSchema>

export const desktopApprovalResponseSchema = v.union([
  v.object({ decision: v.literal('confirm'), reason: v.string() }),
  v.object({ decision: v.picklist(['allow', 'deny']), approval: assistantApprovalSchema, expiresAt: v.number() }),
])
export type DesktopApprovalResponse = v.InferOutput<typeof desktopApprovalResponseSchema>

const valueSchema = v.object({
  app: v.optional(v.picklist(['chatgpt', 'antigravity', 'claude'] satisfies ProfileInput['app'][])),
  name: v.optional(v.string()),
  note: v.optional(v.string()),
  root: v.optional(v.string()),
  source: v.optional(v.picklist(['default', 'managed', 'imported', 'migration'])),
  proxyMode: v.optional(v.picklist(['system', 'manual', 'direct'])),
  proxyAddress: v.optional(v.string()),
  color: v.optional(v.string()),
  launchAfter: v.optional(v.boolean()),
  ids: v.optional(v.array(v.string())),
  theme: v.optional(v.picklist(['auto', 'light', 'dark'])),
  closeBehavior: v.optional(v.picklist(['tray', 'exit'])),
  defaultRoot: v.optional(v.string()),
  scope: v.optional(v.picklist(['login', 'instance', 'data', 'package'])),
  path: v.optional(v.string()),
  replace: v.optional(v.boolean()),
  threadId: v.optional(v.string()),
  folder: v.optional(v.picklist(['profile', 'logs', 'data'])),
})

export const assistantToolInputSchema = v.object({
  action: v.picklist(assistantActions),
  target: v.optional(v.string()),
  values: v.optional(valueSchema),
})

export type AssistantToolInput = v.InferOutput<typeof assistantToolInputSchema>

export function parseAssistantToolInput(input: unknown): AssistantToolInput | undefined {
  const result = v.safeParse(assistantToolInputSchema, input)
  return result.success ? result.output : undefined
}
