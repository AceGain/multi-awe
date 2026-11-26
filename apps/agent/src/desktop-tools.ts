import { TransformStream } from 'node:stream/web'
import type { ChunkType } from '@mastra/core/stream'
import { createTool } from '@mastra/core/tools'
import { parseAssistantToolInput, type AssistantAction } from '@multi-awe/shared/assistant'
import { z } from 'zod'

const text = z.string().trim().min(1)
const target = text.optional().describe('实例名称或本机工具查得的实例 ID')
const name = text.optional().describe('实例或快捷方式名称')
const path = text.optional().describe('用户明确给出的迁移包路径')
const app = z.enum(['chatgpt', 'antigravity', 'claude']).optional().describe('ChatGPT、Antigravity 或 Claude 桌面应用类型')
const proxyFields = {
  proxyMode: z.enum(['system', 'manual', 'direct']).optional().describe('跟随系统、手动代理或直连'),
  proxyAddress: text.optional().describe('无认证的 HTTP 代理地址。只填地址时使用手动代理'),
}
const profileFields = {
  name,
  note: z.string().max(200).optional().describe('实例备注，可传空字符串清除备注'),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional().describe('六位十六进制颜色，例如 #be185d'),
  ...proxyFields,
}
const newProfileFields = {
  ...profileFields,
  root: text.optional().describe('用户指定的实例资料目录'),
  launchAfter: z.boolean().optional().describe('完成创建或导入后是否启动'),
}

function defineDesktopTool(
  description: string,
  actions: Partial<Record<AssistantAction, z.ZodRawShape>>,
  modelFields?: z.ZodRawShape,
) {
  const entries = Object.entries(actions) as [AssistantAction, z.ZodRawShape][]
  const actionSchemas = new Map(entries.map(([action, fields]) => [action, z.strictObject({ action: z.literal(action), ...fields })]))
  const actionDescription = entries.map(([action, fields]) => {
    const parameters = Object.keys(fields)
    return `${action}（${parameters.length ? `可选 ${parameters.join('、')}` : '只填写 action'}）`
  }).join('。')
  const action = z.enum(entries.map(([name]) => name)).describe(actionDescription)
  // Keep the provider-facing schema an object. Validate each action against its own fields before approval or execution.
  const fields: z.ZodRawShape = Object.assign({}, ...entries.map(([, fields]) => fields), modelFields)
  const inputSchema = z.strictObject({ action, ...fields }).superRefine((input, context) => {
    const result = actionSchemas.get(input.action)!.safeParse(input)
    if (!result.success) {
      for (const issue of result.error.issues) context.addIssue({ ...issue })
      return
    }
    const { target, folder, source, root, color } = input as Record<string, unknown>
    if (input.action === 'openFolder' && target && folder && folder !== 'profile') {
      context.addIssue({ code: 'custom', path: ['target'], message: '只有打开实例资料目录时才填写 target。' })
    }
    if (input.action === 'createInstance' && source === 'default' && (root !== undefined || color !== undefined)) {
      context.addIssue({ code: 'custom', path: ['source'], message: '接入源实例时使用应用原有的资料目录和图标。' })
    }
  })
  return { description, inputSchema }
}

const desktopToolDefinitions = {
  multi_awe_query: defineDesktopTool(
    '查询 MultiAWE 实例、运行状态和日志，刷新配置与安装信息，检查代理 TCP 端口或打开目录。readLogs 和 checkProxy 省略 target 时使用全局范围。',
    {
      listInstances: {},
      inspectInstance: { target },
      readLogs: { target },
      refresh: {},
      checkProxy: { target, ...proxyFields },
      openFolder: {
        target,
        folder: z.enum(['profile', 'logs', 'data']).optional().describe('实例资料目录、管理器日志目录或管理器配置目录'),
      },
    },
  ),
  multi_awe_control: defineDesktopTool(
    '控制实例运行或退出 MultiAWE。focusInstance 定位已有窗口，stopInstance 正常停止，forceStopInstance 强制结束，applyAppearance 重新应用已保存的外观。',
    {
      startInstance: { target },
      focusInstance: { target },
      stopInstance: { target },
      forceStopInstance: { target },
      restartInstance: { target },
      applyAppearance: { target },
      exitManager: {},
    },
  ),
  multi_awe_config: defineDesktopTool(
    '读取或修改全局设置，创建、编辑、排序或移除实例管理记录，以及创建快捷方式。接入已有资料目录用 createInstance，导入迁移包用迁移工具。',
    {
      getSettings: {},
      updateSettings: {
        ...proxyFields,
        theme: z.enum(['auto', 'light', 'dark']).optional().describe('跟随系统、浅色或深色主题'),
        closeBehavior: z.enum(['tray', 'exit']).optional().describe('关闭窗口时隐藏到托盘或退出'),
        defaultRoot: text.optional().describe('用户指定的全局默认资料绝对目录'),
      },
      createInstance: {
        ...newProfileFields,
        app,
        source: z.enum(['default', 'managed', 'imported']).optional().describe('接入系统默认、新建独立实例或接入已有资料目录'),
      },
      editInstance: { target, ...profileFields },
      reorderInstances: { ids: z.array(text).optional().describe('按目标顺序排列的全部实例 ID') },
      removeInstance: { target },
      createShortcut: {
        target, name,
        replace: z.boolean().optional().describe('仅在用户明确请求时覆盖同名快捷方式'),
      },
    },
  ),
  multi_awe_migration: defineDesktopTool(
    '导出或导入 ChatGPT、Antigravity 或 Claude Desktop 实例迁移包，或从本机备份恢复管理器配置。路径可通过本机文件选择器补齐，迁移包密码由本机表单收集。',
    {
      exportInstance: { target, path, scope: z.enum(['login', 'instance', 'data']).optional() },
      importInstance: { ...newProfileFields, app, path, scope: z.enum(['login', 'package']).optional() },
      restoreConfig: {},
    },
    {
      scope: z.enum(['login', 'instance', 'data', 'package']).optional().describe(
        'exportInstance 用 instance 导出凭证和资料，Antigravity 和 Claude Desktop 还可显式选择 data（仅实例资料）。importInstance 用 package 按迁移包内容导入。三款应用均支持 login（仅凭证）。',
      ),
    },
  ),
  multi_awe_codex: defineDesktopTool(
    '在独立 ChatGPT 实例中列出近期 Codex 会话、打开已有会话或新建会话。',
    {
      listCodexChats: { target },
      openCodexChat: {
        target,
        threadId: text.optional().describe('会话 ID、用户提供的唯一会话标题，或 latest（最近一条会话）'),
      },
      newCodexChat: { target },
    },
  ),
}

type DesktopToolName = keyof typeof desktopToolDefinitions
export const desktopToolNames = Object.keys(desktopToolDefinitions) as DesktopToolName[]

export function isDesktopToolName(name: string): name is DesktopToolName {
  return Object.hasOwn(desktopToolDefinitions, name)
}

function parseDesktopArguments(name: DesktopToolName, input: unknown): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const { inputSchema } = desktopToolDefinitions[name]
  // OpenAI strict mode fills omitted group fields with null, including fields belonging to sibling actions.
  const args = Object.fromEntries(Object.entries(input).filter(([key, value]) =>
    value != null || key === 'action' || !Object.hasOwn(inputSchema.shape, key)))
  return inputSchema.safeParse(args).data
}

export function parseDesktopToolInput(name: DesktopToolName, input: unknown) {
  const args = parseDesktopArguments(name, input)
  if (!args) return
  const { action, target, ...values } = args
  return parseAssistantToolInput({
    action,
    ...(target !== undefined && { target }),
    ...(Object.keys(values).length > 0 && { values }),
  })
}

export const invalidDesktopInput = '桌面操作参数无效。'

// Client tools have no execute hook. Check the completed arguments before the chat adapter publishes a proposal.
export function validateDesktopProposals() {
  const streamingCalls = new Set<string>()
  return new TransformStream<ChunkType, ChunkType>({
    transform(chunk, controller) {
      if (chunk.type === 'tool-call-input-streaming-start' && isDesktopToolName(chunk.payload.toolName)) {
        streamingCalls.add(chunk.payload.toolCallId)
      }
      if ((chunk.type === 'tool-call-delta' || chunk.type === 'tool-call-input-streaming-end') &&
          streamingCalls.has(chunk.payload.toolCallId)) {
        return
      }
      if (chunk.type !== 'tool-call' || !isDesktopToolName(chunk.payload.toolName)) {
        controller.enqueue(chunk)
        return
      }
      const { toolCallId, toolName } = chunk.payload
      const payload = { toolCallId, toolName }
      const args = parseDesktopArguments(toolName, chunk.payload.args)
      if (streamingCalls.delete(toolCallId)) {
        if (args) controller.enqueue({ ...chunk, type: 'tool-call-delta', payload: { ...payload, argsTextDelta: JSON.stringify(args) } })
        controller.enqueue({ ...chunk, type: 'tool-call-input-streaming-end', payload: { toolCallId } })
      } else if (!args) {
        // AI SDK attaches a tool error to an existing part. Some providers send only a complete call.
        controller.enqueue({ ...chunk, type: 'tool-call-input-streaming-start', payload })
      }
      if (args) {
        controller.enqueue({ ...chunk, payload: { ...chunk.payload, args } })
      } else {
        controller.enqueue({ ...chunk, type: 'tool-error', payload: { ...payload, error: invalidDesktopInput } })
      }
    },
  })
}

export const desktopResultSchema = z.object({
  status: z.enum(['ok', 'pending', 'error', 'cancelled']),
  message: z.string().max(32_000),
  data: z.unknown().optional(),
  approval: z.object({ approved: z.boolean(), reason: z.string().max(2000) }).optional(),
})

export function createDesktopTools(nativeSession: boolean) {
  return Object.fromEntries(desktopToolNames.map(id => {
    const definition = { id, ...desktopToolDefinitions[id] }
    // The legacy chat adapter proposes client actions. The controller can suspend and resume them.
    const tool = nativeSession ? createTool({
      ...definition,
      resumeSchema: desktopResultSchema,
      execute: async (input, context) => {
        const run = context?.agent
        if (run?.resumeData) return desktopResultSchema.parse(run.resumeData)
        if (!run?.suspend) throw new Error('桌面操作需要活动会话。')
        const operation = parseDesktopToolInput(id, input)
        if (!operation) throw new Error(invalidDesktopInput)
        return await run.suspend(operation)
      },
    }) : createTool({ ...definition, requireApproval: true })
    return [id, tool]
  }))
}
