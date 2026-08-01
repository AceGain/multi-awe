import * as v from 'valibot'

export const assistantActions = [
  'listInstances', 'inspectInstance', 'readLogs', 'refresh',
  'getSettings', 'updateSettings', 'createInstance', 'editInstance', 'reorderInstances', 'removeInstance',
  'startInstance', 'focusInstance', 'stopInstance', 'forceStopInstance', 'restartInstance', 'applyAppearance',
  'checkProxy', 'createShortcut', 'openFolder', 'exportInstance', 'importInstance', 'restoreConfig',
  'enableIoSampling', 'retryIoSampling', 'listCodexChats', 'openCodexChat', 'newCodexChat', 'exitManager',
] as const

export type AssistantAction = (typeof assistantActions)[number]

const valueSchema = v.object({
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
  scope: v.optional(v.picklist(['login', 'instance', 'package'])),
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
