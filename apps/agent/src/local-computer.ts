import { randomUUID } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalFilesystem, LocalSandbox } from '@mastra/core/workspace'
import { z } from 'zod'

const maxFileBytes = 128 * 1024
const maxOutputBytes = 16 * 1024
const timeoutMs = 30_000
const filePath = z.string().min(1).max(32_767).describe('本机文件路径，相对路径以用户主目录为起点')
const content = z.string().max(4 * Math.ceil(maxFileBytes / 3)).describe('写入的完整文本，或 encoding 为 base64 时的标准 Base64 内容')
const fileEncoding = z.literal('base64').optional().describe('仅用于读写文件。省略时读写文本，base64 表示按原始字节读写，每次最多 128 KiB')
const command = z.string().min(1).max(24_000)
const shell = z.enum(['cmd', 'powershell'])

// Function-calling APIs expect an object at the top level. Validate the exact action before approval.
export const localComputerToolSchema = z.strictObject({
  action: z.enum(['readFile', 'writeFile', 'runCommand']),
  path: filePath.optional(), content: content.optional(), encoding: fileEncoding, command: command.optional(), shell: shell.optional(),
  cwd: filePath.optional(),
})

export const localComputerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('readFile'), path: filePath, encoding: fileEncoding }),
  z.strictObject({ action: z.literal('writeFile'), path: filePath, content, encoding: fileEncoding }),
  z.strictObject({ action: z.literal('runCommand'), shell, command, cwd: filePath.optional() }),
])

type Input = z.infer<typeof localComputerSchema>
type Result = { status: 'ok' | 'error'; message: string; data?: unknown }

const filesystem = new LocalFilesystem({ basePath: homedir(), contained: false })
// Keep the sidecar bearer token and provider credentials out of the shell environment.
const windowsEnvironment = Object.fromEntries([
  'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []))
const sandbox = new LocalSandbox({ workingDirectory: homedir(), env: windowsEnvironment, timeout: timeoutMs })

function resolvePath(path: string) {
  if (!path.trim() || path.includes('\0')) throw new Error('本机路径无效。')
  if (process.platform === 'win32' && (/^[\\/]/.test(path) || /^[a-z]:(?![\\/])/i.test(path))) {
    throw new Error('请选择本机的绝对盘符路径或相对用户主目录的路径。')
  }
  const resolved = filesystem.resolveAbsolutePath(path)
  if (!resolved) throw new Error('本机路径无效。')
  if (process.platform === 'win32') {
    const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[0-9¹²³]) *([.]|$)/i
    const segments = resolved.slice(3).split(/[\\/]/)
    if (!/^[a-z]:[\\/]/i.test(resolved) || segments.some(name => reserved.test(name) || name.includes(':'))) {
      throw new Error('请选择本机普通文件或目录，设备路径和备用数据流不可用。')
    }
  }
  return resolved
}

async function readFileData(path: string, encoding?: 'base64', signal?: AbortSignal) {
  // LocalFilesystem.readFile reads to EOF. Bound the read even if the file grows after stat.
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('请选择普通文件。')
    if (info.size > maxFileBytes) throw new Error('文件大小超过 128 KiB。')
    const buffer = Buffer.alloc(maxFileBytes + 1)
    let length = 0
    while (length <= maxFileBytes) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxFileBytes) throw new Error('文件大小超过 128 KiB。')
    const bytes = buffer.subarray(0, length)
    if (encoding === 'base64') return { path, encoding, content: bytes.toString('base64'), bytes: length }
    const bom = buffer.readUInt16BE(0)
    const textEncoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8'
    let content: string
    try {
      content = new TextDecoder(textEncoding, { fatal: true }).decode(bytes)
    } catch {
      throw new Error('文本文件需要使用 UTF-8 或带 BOM 的 UTF-16 编码。')
    }
    if (content.includes('\0')) throw new Error('文件包含二进制内容。')
    return { path, content, bytes: length }
  } finally {
    await handle.close()
  }
}

async function runCommand(input: Extract<Input, { action: 'runCommand' }>, signal?: AbortSignal): Promise<Result> {
  if (process.platform !== 'win32') throw new Error('此命令工具需要 Windows。')
  const cwd = resolvePath(input.cwd ?? homedir())
  const options = { cwd, abortSignal: signal, timeout: timeoutMs, maxRetainedBytes: maxOutputBytes }
  let batchFile: string | undefined
  try {
    let command: string
    let env: NodeJS.ProcessEnv
    if (input.shell === 'cmd') {
      const path = join(tmpdir(), `multi-awe-${randomUUID()}.cmd`)
      const script = '@echo off\r\n' + input.command.replace(/\r?\n/g, '\r\n') + '\r\n'
      await filesystem.writeFile(path, script, { overwrite: false })
      batchFile = path
      env = { MULTIAWE_CMD_SCRIPT: batchFile }
      // Switch to UTF-8 before cmd opens the batch file so multibyte lines retain their offsets.
      command = '"%SystemRoot%\\System32\\chcp.com" 65001 >nul && "%SystemRoot%\\System32\\cmd.exe" /d /v:off /s /c ""%MULTIAWE_CMD_SCRIPT%""'
    } else {
      // The command travels as data, outside cmd.exe quoting and its 8191-character line limit.
      env = { MULTIAWE_POWERSHELL_SCRIPT: input.command + '\nif (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }' }
      const wrapper = [
        "$ProgressPreference = 'SilentlyContinue'",
        '$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
        '$script = [ScriptBlock]::Create($env:MULTIAWE_POWERSHELL_SCRIPT)',
        'Remove-Item Env:MULTIAWE_POWERSHELL_SCRIPT',
        '. $script',
      ].join('; ')
      command = `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "${wrapper}"`
    }
    signal?.throwIfAborted()
    const result = await sandbox.executeCommand!(command, [], { ...options, env })
    const { exitCode, stdout, stderr, stdoutTruncated, stderrTruncated, timedOut, killed } = result
    const data = { cwd, exitCode, stdout, stderr, stdoutTruncated, stderrTruncated }
    if (signal?.aborted) return { status: 'error', message: '命令已取消。', data }
    if (timedOut) return { status: 'error', message: '命令运行超过 30 秒，已终止。', data }
    if (killed || !result.success) return { status: 'error', message: `命令运行失败，退出码 ${exitCode}。`, data }
    return { status: 'ok', message: '命令已执行。', data }
  } finally {
    if (batchFile) await unlink(batchFile).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

export async function executeLocalComputer(input: Input, signal?: AbortSignal): Promise<Result> {
  try {
    signal?.throwIfAborted()
    const operation = localComputerSchema.parse(input)
    if (operation.action === 'runCommand') return await runCommand(operation, signal)
    const path = resolvePath(operation.path)
    if (operation.action === 'readFile') {
      const data = await readFileData(path, operation.encoding, signal)
      return { status: 'ok', message: operation.encoding ? '已读取文件字节。' : '已读取文本文件。', data }
    }
    const bytes = Buffer.from(operation.content, operation.encoding ?? 'utf8')
    if (operation.encoding === 'base64' && bytes.toString('base64') !== operation.content) {
      throw new Error('需要完整的标准 Base64 内容，请检查字符、填充和空白。')
    }
    if (bytes.length > maxFileBytes) throw new Error('写入内容大小超过 128 KiB。')
    await filesystem.writeFile(path, bytes)
    return { status: 'ok', message: operation.encoding ? '已写入文件字节。' : '已写入 UTF-8 文本文件。', data: { path, bytes: bytes.length } }
  } catch (error) {
    return { status: 'error', message: signal?.aborted ? '操作已取消。' : error instanceof Error ? error.message : String(error) }
  }
}
