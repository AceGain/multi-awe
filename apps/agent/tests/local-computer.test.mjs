import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { executeLocalComputer } from '../src/local-computer.ts'

async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'multi-awe 本机工具-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  return directory
}

test('writes UTF-8 text by home-relative path and reads it by absolute path', async t => {
  const path = join(await tempDirectory(t), '子目录', '文档.txt')
  const content = '第一行\r\n第二行\n🎨'
  const write = await executeLocalComputer({ action: 'writeFile', path: relative(homedir(), path), content })
  assert.equal(write.status, 'ok', write.message)
  assert.deepEqual(await readFile(path), Buffer.from(content))
  const read = await executeLocalComputer({ action: 'readFile', path })
  assert.deepEqual(read.data, { path, content, bytes: Buffer.byteLength(content) })
})

test('accepts UTF-16 BOM text, rejects binary and oversized files, and skips cancelled writes', async t => {
  const path = join(await tempDirectory(t), 'note.txt')
  await writeFile(path, Buffer.from('\uFEFF中文', 'utf16le'))
  assert.equal((await executeLocalComputer({ action: 'readFile', path })).data.content, '中文')
  await writeFile(path, Buffer.from([0, 1, 2]))
  assert.equal((await executeLocalComputer({ action: 'readFile', path })).status, 'error')
  await writeFile(path, Buffer.alloc(128 * 1024 + 1))
  assert.match((await executeLocalComputer({ action: 'readFile', path })).message, /128 KiB/)
  const write = await executeLocalComputer({ action: 'writeFile', path, content: '禁止写入' }, AbortSignal.abort())
  assert.equal(write.status, 'error')
  assert.equal((await readFile(path)).length, 128 * 1024 + 1)
})

test('round-trips arbitrary bytes, empty files and the 128 KiB boundary through standard Base64', async t => {
  const path = join(await tempDirectory(t), 'bytes.bin')
  const max = 128 * 1024
  for (const original of [Buffer.from([0, 0xff, 0xfe, 0x80, 1, 0x0d, 0x0a]), Buffer.alloc(0), Buffer.alloc(max, 0xe7)]) {
    const content = original.toString('base64')
    const write = await executeLocalComputer({ action: 'writeFile', path, content, encoding: 'base64' })
    assert.equal(write.status, 'ok', write.message)
    assert.deepEqual(await readFile(path), original)
    const read = await executeLocalComputer({ action: 'readFile', path, encoding: 'base64' })
    assert.equal(read.status, 'ok', read.message)
    assert.deepEqual(read.data, { path, encoding: 'base64', bytes: original.length, content })
  }
})

test('rejects malformed, noncanonical and oversized Base64 without overwriting the target', async t => {
  const path = join(await tempDirectory(t), 'existing.bin')
  const original = Buffer.from([0xde, 0xad, 0xbe, 0xef])
  await writeFile(path, original)
  for (const content of ['abc', '/x==', 'AA==\n', 'A?==', '_w==', Buffer.alloc(128 * 1024 + 1).toString('base64')]) {
    const write = await executeLocalComputer({ action: 'writeFile', path, content, encoding: 'base64' })
    assert.equal(write.status, 'error')
    assert.deepEqual(await readFile(path), original)
  }
})

const windows = { skip: process.platform !== 'win32' }
test('Windows device names, named pipes and remote paths fail before opening them', windows, async () => {
  for (const path of ['NUL', 'CON.txt', 'lpt¹.log', 'CONOUT$', 'C:\\tmp\\AUX .log', 'C:\\note.txt:stream',
    '\\\\.\\pipe\\multi-awe', '\\\\?\\GLOBALROOT\\Device\\NamedPipe', '\\\\remote\\share\\foo', '//remote/share/foo']) {
    for (const input of [{ action: 'readFile', path }, { action: 'writeFile', path, content: 'x' }]) {
      const result = await executeLocalComputer(input)
      assert.equal(result.status, 'error', path)
      assert.match(result.message, /请选择本机/, path)
    }
  }
})

test('CMD runs multiline batch syntax with Chinese text and reports the original exit code', windows, async t => {
  const cwd = await tempDirectory(t)
  await writeFile(join(cwd, 'cmd.exe'), 'invalid executable')
  const command = ['echo 第一行', 'echo 第二行 ^& 二', 'echo %CD%', 'echo 错误 1>&2', 'exit /b 7'].join('\n')
  const result = await executeLocalComputer({ action: 'runCommand', shell: 'cmd', command, cwd })
  assert.equal(result.status, 'error')
  assert.equal(result.data?.exitCode, 7, JSON.stringify(result))
  assert.match(result.data.stdout, /第一行\r?\n第二行 & 二/)
  assert.ok(result.data.stdout.includes(cwd))
  assert.match(result.data.stderr, /错误/)
})

test('PowerShell runs quoted Unicode and multiline commands from the home directory', windows, async t => {
  const command = ["$s = '你好 & 世界'", "Write-Output $s", '(Get-Location).Path'].join('\n')
  const result = await executeLocalComputer({ action: 'runCommand', shell: 'powershell', command })
  assert.equal(result.status, 'ok', JSON.stringify(result))
  assert.match(result.data.stdout, /你好 & 世界/)
  assert.ok(result.data.stdout.includes(homedir()))
  const failure = await executeLocalComputer({ action: 'runCommand', shell: 'powershell', command: 'exit 9' })
  assert.equal(failure.status, 'error')
  assert.equal(failure.data?.exitCode, 9, JSON.stringify(failure))
  const cwd = await tempDirectory(t)
  await writeFile(join(cwd, 'powershell.exe'), 'invalid executable')
  const nativeFailure = await executeLocalComputer({
    action: 'runCommand', shell: 'powershell', command: 'cmd.exe /d /c exit 7', cwd,
  })
  assert.equal(nativeFailure.status, 'error')
  assert.equal(nativeFailure.data?.exitCode, 7, JSON.stringify(nativeFailure))
})

test('command output is bounded and an in-flight command can be cancelled', windows, async () => {
  const long = await executeLocalComputer({ action: 'runCommand', shell: 'powershell', command: "'a' * 25000" })
  assert.equal(long.status, 'ok', JSON.stringify(long))
  assert.equal(long.data.stdoutTruncated, true)
  assert.ok(Buffer.byteLength(long.data.stdout) <= 16 * 1024)
  const cancelled = await executeLocalComputer(
    { action: 'runCommand', shell: 'powershell', command: 'Start-Sleep -Seconds 20' }, AbortSignal.timeout(400),
  )
  assert.equal(cancelled.status, 'error')
  assert.match(cancelled.message, /取消/)
})
