import { execFileSync } from 'node:child_process'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { LocalFilesystem, LocalSandbox, Workspace, WORKSPACE_TOOLS, type FileContent, type ReadOptions, type WorkspaceToolsConfig, type WriteOptions } from '@mastra/core/workspace'
import { additionalWorkspaceTools, agentToolNames, isLocalComputerInput, operationPath, type LocalComputerInput } from '@multi-awe/shared/assistant-local'

const { FILESYSTEM, SANDBOX } = WORKSPACE_TOOLS
const fileLimit = 128 * 1024
const workspaceToolConfig = {
  [FILESYSTEM.READ_FILE]: { name: 'read_file', enabled: true, maxOutputTokens: fileLimit, mediaTypes: false },
  [FILESYSTEM.LIST_FILES]: { name: 'list_files', enabled: true },
  [FILESYSTEM.FILE_STAT]: { name: 'file_stat', enabled: true },
  [FILESYSTEM.GREP]: { name: 'grep', enabled: true },
  [FILESYSTEM.WRITE_FILE]: { name: 'write_file', enabled: true },
  [FILESYSTEM.EDIT_FILE]: { name: 'edit_file', enabled: true },
  [FILESYSTEM.DELETE]: { name: 'delete', enabled: true },
  [FILESYSTEM.MKDIR]: { name: 'mkdir', enabled: true },
  [FILESYSTEM.AST_EDIT]: { name: 'ast_edit', enabled: true },
  [FILESYSTEM.APPLY_PATCH]: { name: 'apply_patch', enabled: true },
  [SANDBOX.EXECUTE_COMMAND]: { name: 'execute_command', enabled: true, maxOutputTokens: 4096 },
  [SANDBOX.GET_PROCESS_OUTPUT]: { name: 'get_process_output', enabled: true },
  [SANDBOX.KILL_PROCESS]: { name: 'kill_process', enabled: true },
} satisfies WorkspaceToolsConfig
export const desktopWorkspaceTools = Object.values(workspaceToolConfig).map(tool => tool.name)

// These are display and approval records, including the format used by saved chats.
// Mastra owns the tools' schemas, execution and model-facing results.
export function workspaceOperation(name: string, args: unknown, filesystem?: LocalFilesystem): LocalComputerInput | undefined {
  if (!args || typeof args !== 'object') return
  const { path, content, offset, limit, encoding, showLineNumbers, overwrite, command, cwd, timeout, tail, background } = args as Record<string, unknown>
  let operation: unknown
  if (name === 'read_file') {
    operation = { action: 'readFile', path, encoding: encoding ?? undefined, showLineNumbers: showLineNumbers ?? undefined,
      offset: offset == null ? undefined : Number(offset), limit: limit == null ? undefined : Number(limit) }
  } else if (name === 'write_file') {
    operation = { action: 'writeFile', path, content, overwrite: overwrite ?? undefined }
  } else if (name === 'execute_command') {
    operation = { action: 'runCommand', shell: 'cmd', command, cwd: cwd ?? undefined, background: background ?? undefined,
      timeout: timeout == null ? undefined : Number(timeout), tail: tail == null ? undefined : Number(tail) }
  } else {
    const agentTool = agentToolNames.find(tool => tool === name)
    if (agentTool) return { action: 'agentTool', tool: agentTool, args: args as Record<string, unknown> }
    const tool = additionalWorkspaceTools.find(tool => tool === name)
    if (tool) operation = { action: 'workspaceTool', tool, args }
  }
  if (!isLocalComputerInput(operation)) return
  if (!filesystem || operation.action === 'agentTool') return operation
  const target = operationPath(operation)
  const resolvedPath = target && filesystem.resolveAbsolutePath(target)
  return resolvedPath && resolvedPath !== target ? { ...operation, resolvedPath } : operation
}

function checkedPath(filesystem: LocalFilesystem, path: string) {
  if (!path.trim() || path.includes('\0')) throw new Error('本机路径无效。')
  const resolved = filesystem.resolveAbsolutePath(path)
  if (!resolved) throw new Error('本机路径无效。')
  if (process.platform === 'win32') {
    const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[0-9¹²³]) *([.]|$)/i
    if (/^[\\/]|^[a-z]:(?![\\/])/i.test(path) || !/^[a-z]:[\\/]/i.test(resolved) ||
        resolved.slice(3).split(/[\\/]/).some(name => reserved.test(name) || name.includes(':'))) {
      throw new Error('请选择本机普通文件或目录。')
    }
  }
  return resolved
}

// These native tools return explanatory text for some rejected operations.
// Preserve that text for the model and reflect the outcome on the desktop card.
export function workspaceOperationFailed(input: LocalComputerInput, result: unknown) {
  if (result && typeof result === 'object' && 'isError' in result && result.isError === true) return true
  if (input.action !== 'workspaceTool' || typeof result !== 'string') return false
  if (input.tool === 'apply_patch') return result.startsWith('Patch not applied,')
  if (input.tool === 'edit_file') return !result.startsWith('Replaced ')
  if (input.tool === 'ast_edit') return /^(?:Error:|File not found:|Cannot perform AST edits|Unsupported file type|@ast-grep\/napi is not available)/.test(result)
  if (input.tool === 'kill_process') return !result.startsWith('Process ' + input.args.pid + ' has been killed.')
  return false
}

// The desktop application's byte limit also applies to a file that grows after stat().
class DesktopFilesystem extends LocalFilesystem {
  // Multi-file patches stat every target before the first change. Applying the
  // desktop path rules here covers move destinations as well as single-file tools.
  override async stat(path: string) {
    checkedPath(this, path)
    return super.stat(path)
  }

  override async writeFile(path: string, content: FileContent, options?: WriteOptions) {
    if (Buffer.byteLength(content) > fileLimit) throw new Error('写入内容超过 128 KiB。')
    return super.writeFile(checkedPath(this, path), content, options)
  }

  override async readFile(path: string, options?: ReadOptions): Promise<string | Buffer> {
    const handle = await open(checkedPath(this, path), 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw new Error('请选择普通文件。')
      if (stat.size > fileLimit) throw new Error('文件大小超过 128 KiB。')
      const buffer = Buffer.alloc(fileLimit + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size > fileLimit) throw new Error('文件大小超过 128 KiB。')
      const bytes = buffer.subarray(0, size)
      if (!options?.encoding) return bytes
      if (!['utf8', 'utf-8'].includes(options.encoding)) return bytes.toString(options.encoding)
      const bom = buffer.readUInt16BE(0)
      const text = new TextDecoder(bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8', { fatal: true }).decode(bytes)
      if (text.includes('\0')) throw new Error('请使用二进制编码读取文件。')
      return text
    } finally {
      await handle.close()
    }
  }
}

function windowsOutputEncoding() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return
  const system = join(process.env.SystemRoot, 'System32')
  function codePage(program: string, args: string[]) {
    try {
      const output = execFileSync(join(system, program), args, { windowsHide: true, timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] })
      return output.toString('latin1').match(/(\d+)\s*$/)?.[1]
    } catch { return undefined }
  }
  // The installed GUI can start the sidecar without an attached console.
  const page = codePage('chcp.com', []) ?? codePage('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'])
  if (!page) return
  try {
    const labels: Record<string, string> = { '65001': 'utf-8', '936': 'gbk', '950': 'big5', '932': 'shift_jis', '949': 'euc-kr', '866': 'ibm866' }
    return new TextDecoder(labels[page] ?? 'windows-' + page).encoding
  } catch { return undefined }
}

const outputEncoding = windowsOutputEncoding()
export function createDesktopWorkspace(
  basePath = process.env.MULTIAWE_ASSISTANT_WORKSPACE || join(process.env.LOCALAPPDATA || homedir(), 'MultiAWE', 'Agent'),
) {
  const filesystem = new DesktopFilesystem({ basePath, contained: false })
  // Keep sidecar and model credentials out of child processes.
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE',
    'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData']
    .flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
  const sandbox = new LocalSandbox({ workingDirectory: filesystem.basePath, env, outputEncoding, timeout: 30_000 })
  return new Workspace({
    filesystem, sandbox,
    tools: {
      enabled: false,
      ...workspaceToolConfig,
      hooks: { async beforeToolCall({ toolName, input }) {
        const operation = workspaceOperation(toolName, input)
        if (!operation) throw new Error('本机工具参数无效。')
        if (operation.action === 'runCommand') {
          // Resolve relative command directories the same way as file tool paths.
          if (operation.cwd) Object.assign(input as object, { cwd: checkedPath(filesystem, operation.cwd) })
          if (operation.timeout !== undefined && (operation.timeout <= 0 || (!operation.background && operation.timeout > 30))) {
            throw new Error('超时须为正数，前台命令最长运行 30 秒。')
          }
        } else if (operation.action === 'workspaceTool') {
          if (typeof operation.args.path === 'string') checkedPath(filesystem, operation.args.path)
          if (operation.tool === 'get_process_output' || operation.tool === 'kill_process') {
            if (typeof operation.args.pid !== 'string' || !await sandbox.processes.get(operation.args.pid, { release: false })) {
              throw new Error('当前会话中找不到这个后台进程。')
            }
          }
        } else if (operation.action === 'readFile' || operation.action === 'writeFile') {
          checkedPath(filesystem, operation.path)
        }
      } },
    },
  })
}
