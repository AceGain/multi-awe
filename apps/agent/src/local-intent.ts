import type { LocalComputerInput } from '@multi-awe/shared/assistant-local'

// These exact commands take no arguments and only report local state. Shell
// operators, options and substitutions intentionally fall outside this set.
const localQueries = {
  cmd: new Set(['cd', 'dir', 'ver']),
  powershell: new Set(['get-date', 'get-location', 'get-childitem']),
}

export function requiresLocalConfirmation(input: LocalComputerInput, userMessage: string): boolean {
  const message = userMessage.trimStart().replace(/^(?:请\s*|please\s+)/i, '')
  if (input.action === 'readFile') {
    if (mentionsDocument(message, input.path, 'read')) return false
    const match = /^(?:读取(?:文件)?\s*|read(?:\s+file)?\s+)([\s\S]+)$/i.exec(message)
    return !match || !matchesPath(match[1]!, input.path)
  }
  if (input.action === 'writeFile') {
    // Only authorize encoded bytes from a literal request that also names the encoding.
    // Otherwise the card discloses that the approved bytes differ from the displayed text.
    if (input.encoding === 'base64') {
      const match = /^(?:写入\s*Base64\s+|write\s+base64\s+)([\s\S]*)$/i.exec(message)
      if (!match) return true
      return !matchesWrite(match[1]!, input.path, input.content)
    }
    if (mentionsDocument(message, input.path, 'write')) return false
    const match = /^(?:写入(?:文件)?\s*|write(?:\s+file)?\s+)([\s\S]+)$/i.exec(message)
    return !match || !matchesWrite(match[1]!, input.path, input.content)
  }

  // A model-selected working directory changes what every relative argument
  // addresses. The user can specify it on the first line, then give the command.
  let invocation = message
  if (localQueries[input.shell].has(input.command.toLowerCase()) && !input.cwd) return false
  if (input.cwd !== undefined) {
    const directory = /^(?:工作目录|cwd)[ \t]*[:：][ \t]*(.+)\r?\n([\s\S]+)$/i.exec(invocation)
    if (!directory || !matchesPath(directory[1]!, input.cwd)) return true
    invocation = directory[2]!
  }
  const match = /^(?:(?:使用|用|运行|执行)\s*)?(cmd|powershell)(?:\.exe)?(?:\s*(?:运行|执行)\s*|[ \t]*[:：][ \t]?|[ \t]+)([\s\S]+)$/i.exec(invocation)
  return !match || match[1]!.toLowerCase() !== input.shell || !matchesLiteral(match[2]!, input.command)
}

function matchesWrite(request: string, path: string, content: string) {
  for (const target of [path, '`' + path + '`', '"' + path + '"']) {
    if (!request.startsWith(target)) continue
    const specified = /^[ \t]*[:：][ \t]?([\s\S]*)$/.exec(request.slice(target.length))
    if (specified && matchesLiteral(specified[1]!, content)) return true
  }
  return false
}

// A quoted document path also works in conversational requests such as
// “把会议纪要整理成 `notes.txt`”. Other writes bind the supplied contents too.
function mentionsDocument(message: string, path: string, access: 'read' | 'write') {
  if (!/\.(?:txt|md|csv|log)$/i.test(path) || /[\r\n"`]/.test(path) || /^[\\/]{2}/.test(path)) return false
  for (const token of ['`' + path + '`', '"' + path + '"']) {
    const offset = message.indexOf(token)
    if (offset < 0) continue
    if (access === 'read') return true
    const beforeTarget = message.slice(0, offset).trimEnd()
    if (!/^[。.!！\s]*$/.test(message.slice(offset + token.length))) continue
    if (/(?:写入|写到|保存到|保存为|另存为|整理成|\b(?:save (?:as|to)|write to))$/i.test(beforeTarget) &&
        !/(?:不要|别|禁止|do not|don't)/i.test(beforeTarget)) return true
  }
  return false
}

function matchesLiteral(text: string, value: string): boolean {
  if (text === value || text === '`' + value + '`') return true
  const block = /^\r?\n?```[\w-]*\r?\n([\s\S]*)\r?\n```$/.exec(text)
  return block !== null && block[1] === value
}

function matchesPath(text: string, path: string): boolean {
  return text === '"' + path + '"' || matchesLiteral(text, path)
}
