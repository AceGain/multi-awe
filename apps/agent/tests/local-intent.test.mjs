import assert from 'node:assert/strict'
import test from 'node:test'
import { requiresLocalConfirmation } from '../src/local-intent.ts'

test('local file authorization binds the entire path and file contents to the current request', () => {
  const read = { action: 'readFile', path: 'example.txt' }
  assert.equal(requiresLocalConfirmation(read, '请读取 `example.txt`'), false)
  assert.equal(requiresLocalConfirmation(read, '不要读取 example.txt'), true)
  assert.equal(requiresLocalConfirmation(read, '读取 example.txt.bak'), true)
  const write = { ...read, action: 'writeFile', content: '第一行\n 第二行' }
  assert.equal(requiresLocalConfirmation(write, '请写入 `example.txt`：\n```text\n第一行\n 第二行\n```'), false)
  assert.equal(requiresLocalConfirmation({ ...write, content: '第一行' }, '写入 example.txt：第一行\n 第二行'), true)
  assert.equal(requiresLocalConfirmation({ ...write, content: '' }, '写入 example.txt：'), false)
  assert.equal(requiresLocalConfirmation(write, '把会议纪要保存到 `example.txt`'), false)
  assert.equal(requiresLocalConfirmation(write, '请读取 `example.txt`'), true)
  assert.equal(requiresLocalConfirmation(write, '写入 `example.txt`：其他内容'), true)
  assert.equal(requiresLocalConfirmation({ ...write, path: 'script.ps1' }, '更新 `script.ps1`'), true)
  const binary = { ...write, path: 'raw.bin', content: 'AP8=', encoding: 'base64' }
  assert.equal(requiresLocalConfirmation(binary, '写入 raw.bin：AP8='), true)
  assert.equal(requiresLocalConfirmation(binary, '写入 Base64 raw.bin：AP8='), false)
})

test('shell authorization binds shell, complete command and working directory', () => {
  const command = { action: 'runCommand', shell: 'powershell', command: "Write-Output 'hello'" }
  assert.equal(requiresLocalConfirmation(command, "用 PowerShell 执行 `Write-Output 'hello'`"), false)
  assert.equal(requiresLocalConfirmation(command, "解释 PowerShell: Write-Output 'hello'"), true)
  assert.equal(requiresLocalConfirmation(command, "CMD: Write-Output 'hello'"), true)
  assert.equal(requiresLocalConfirmation(command, 'PowerShell: "' + command.command + '"'), true)
  assert.equal(requiresLocalConfirmation({ ...command, command: 'Get-Date; Get-Location' }, 'PowerShell: Get-Date'), true)
  assert.equal(requiresLocalConfirmation({ ...command, cwd: 'Desktop' }, "PowerShell: Write-Output 'hello'"), true)
  assert.equal(requiresLocalConfirmation({ ...command, cwd: 'Desktop' }, "工作目录：Desktop\r\nPowerShell: Write-Output 'hello'"), false)
  assert.equal(requiresLocalConfirmation({ ...command, command: 'Get-Date' }, '现在几点了'), false)
})
