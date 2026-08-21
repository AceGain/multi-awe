import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test, { after } from 'node:test'
import { createWorkspaceTools } from '@mastra/core/workspace'
import { createDesktopWorkspace, workspaceOperationFailed } from '../src/workspace.ts'

const workspaceParent = await mkdtemp(join(tmpdir(), 'multi-awe 本机工作区-'))
const workspacePath = join(workspaceParent, 'Agent')
const workspace = createDesktopWorkspace(workspacePath)
after(async () => {
  await workspace.stop()
  await rm(workspaceParent, { force: true, recursive: true })
})
const tools = await createWorkspaceTools(workspace)
const read = tools.read_file
const write = tools.write_file
const shell = tools.execute_command
const windows = { skip: process.platform !== 'win32' }

async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'multi-awe 本机工具-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  return directory
}

test('native write and read use workspace-relative paths, UTF-8, line ranges and overwrite control', async () => {
  const relativePath = join('子目录', '文档.txt')
  const path = join(workspacePath, relativePath)
  const content = '第一行\r\n第二行\n🎨'
  assert.match(await write.execute({ path: relativePath, content }, {}), /Wrote/)
  assert.deepEqual(await readFile(path), Buffer.from(content))
  const selected = await read.execute({ path, offset: 2, limit: 1, showLineNumbers: false }, {})
  assert.match(selected, /lines 2-2 of 3/)
  assert.equal(selected.split('\n').at(-1), '第二行')
  await assert.rejects(write.execute({ path, content: '替换', overwrite: false }, {}))
  assert.equal(await readFile(path, 'utf8'), content)
})

test('UTF-16 BOM files remain readable, and a binary file can be read explicitly as bytes', async t => {
  const path = join(await tempDirectory(t), 'note.txt')
  await writeFile(path, Buffer.from('\uFEFF中文', 'utf16le'))
  assert.match(await read.execute({ path }, {}), /中文/)
  await writeFile(path, Buffer.from([0, 1, 255]))
  await assert.rejects(read.execute({ path }, {}))
  assert.match(await read.execute({ path, encoding: 'hex' }, {}), /0001ff$/)
})

test('native Base64 reads preserve the exact bytes through the 128 KiB boundary', async t => {
  const path = join(await tempDirectory(t), 'bytes.bin')
  for (const bytes of [Buffer.from([0, 0xff, 0xfe, 0x80, 1, 13, 10]), Buffer.alloc(0), Buffer.alloc(128 * 1024, 0xe7)]) {
    await writeFile(path, bytes)
    const encoded = await read.execute({ path, encoding: 'base64' }, {})
    assert.equal(encoded.split('\n').at(-1), bytes.toString('base64'))
  }
  await writeFile(path, Buffer.alloc(128 * 1024 + 1))
  await assert.rejects(read.execute({ path, encoding: 'base64' }, {}), /128 KiB/)
  await assert.rejects(write.execute({ path, content: '中'.repeat(48_000) }, {}), /128 KiB/)
  assert.equal((await readFile(path)).length, 128 * 1024 + 1)
})

test('desktop workspace rejects device names, remote paths and data streams before opening', windows, async () => {
  for (const path of ['NUL', 'CON.txt', 'lpt¹.log', 'CONOUT$', 'C:\\tmp\\AUX .log', 'C:\\note.txt:stream',
    '\\\\.\\pipe\\multi-awe', '\\\\?\\GLOBALROOT\\Device\\NamedPipe', '\\\\remote\\share\\foo', '//remote/share/foo']) {
    await assert.rejects(read.execute({ path }, {}), /请选择本机/, path)
    await assert.rejects(write.execute({ path, content: 'x' }, {}), /请选择本机/, path)
  }
})

test('native Windows shell reports Unicode stdout, stderr, cwd and original exit code', windows, async t => {
  const cwd = await tempDirectory(t)
  const output = await shell.execute({ cwd, command: 'echo 第一行 & echo %CD% & echo 错误 1>&2 & exit /b 7' }, {})
  assert.match(output, /第一行/)
  assert.match(output, /错误/)
  assert.ok(output.includes(cwd), output)
  const relativeCwd = await shell.execute({ cwd: relative(workspacePath, cwd), command: 'cd' }, {})
  assert.equal(relativeCwd.trim(), cwd)
  assert.equal((await shell.execute({ command: 'cd' }, {})).trim(), workspacePath)
  assert.match(output, /Exit code: 7$/)
  assert.match(await shell.execute({ command: 'powershell.exe -NoProfile -Command "exit 9"' }, {}), /Exit code: 9$/)
  assert.match(await shell.execute({ command: 'time /t' }, {}), /\d{1,2}:\d{2}/)
})

test('native foreground commands honor output and timeout limits and can be cancelled', windows, async () => {
  const long = await shell.execute({ command: 'powershell.exe -NoProfile -Command "1..10000 | ForEach-Object { Write-Output $_ }"', tail: 3 }, {})
  assert.match(long, /10000/)
  assert.ok(long.length < 1000)
  await assert.rejects(shell.execute({ command: 'echo test', timeout: 31 }, {}), /30 秒/)
  const signal = AbortSignal.timeout(400)
  const start = Date.now()
  const output = await shell.execute({ command: 'powershell.exe -NoProfile -Command "Start-Sleep -Seconds 15"' }, { abortSignal: signal })
  assert.equal(signal.aborted, true)
  assert.ok(Date.now() - start < 8000, 'the long-running shell should have stopped')
  assert.match(output, /Exit code: -?[1-9]/)
})

test('native file tools list, stat, grep, edit, structurally rename and delete real files', async t => {
  const root = await tempDirectory(t)
  const path = join(root, 'src', 'sample.ts')
  const run = (name, args) => tools[name].execute(args, {})
  await run('mkdir', { path: join(root, 'src'), recursive: true })
  await run('write_file', { path, content: 'const original = 1;\nconsole.log(original);\n' })
  assert.match(await run('list_files', { path: root, maxDepth: 3 }), /sample\.ts/)
  assert.match(await run('file_stat', { path }), /sample\.ts/)
  assert.match(await run('grep', { path: root, pattern: 'original' }), /const original = 1/)
  assert.match(await run('edit_file', { path, old_string: '= 1', new_string: '= 2' }), /Replaced 1/)
  await run('ast_edit', { path, transform: 'rename', targetName: 'original', newName: 'updated' })
  assert.equal(await readFile(path, 'utf8'), 'const updated = 2;\nconsole.log(updated);\n')
  await run('delete', { path: join(root, 'src'), recursive: true })
  await assert.rejects(readFile(path), { code: 'ENOENT' })
})

test('native multi-file patches apply together and failed preflight leaves existing files unchanged', async t => {
  const root = await tempDirectory(t)
  const first = relative(workspacePath, join(root, 'first.txt')).replaceAll('\\', '/')
  const next = relative(workspacePath, join(root, 'next.txt')).replaceAll('\\', '/')
  await writeFile(join(root, 'first.txt'), 'before\n')
  const apply = lines => tools.apply_patch.execute({ patch: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') }, {})
  const rejected = await apply(['*** Add File: ' + next, '+uncommitted', '*** Update File: ' + first, '@@', '-absent', '+after'])
  assert.equal(workspaceOperationFailed({ action: 'workspaceTool', tool: 'apply_patch', args: {} }, rejected), true)
  await assert.rejects(readFile(join(root, 'next.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(root, 'first.txt'), 'utf8'), 'before\n')
  assert.match(await apply(['*** Add File: ' + next, '+new', '*** Update File: ' + first, '@@', '-before', '+after']), /Applied patch/)
  assert.equal((await readFile(join(root, 'next.txt'), 'utf8')).trimEnd(), 'new')
  assert.equal(await readFile(join(root, 'first.txt'), 'utf8'), 'after\n')
  if (process.platform === 'win32') {
    await assert.rejects(apply(['*** Update File: ' + first, '*** Move to: NUL']), /请选择本机/)
    assert.equal(await readFile(join(root, 'first.txt'), 'utf8'), 'after\n')
  }
})

test('a workspace can read, wait for and stop its own background processes', windows, async t => {
  const owner = createDesktopWorkspace(workspacePath)
  const other = createDesktopWorkspace(workspacePath)
  t.after(() => Promise.all([owner.stop(), other.stop()]))
  const owned = await createWorkspaceTools(owner)
  const foreign = await createWorkspaceTools(other)
  const start = async command => {
    const reply = await owned.execute_command.execute({ command, background: true, timeout: 15 }, {})
    const match = /PID: (\d+)/.exec(reply)
    assert.ok(match, reply)
    return match[1]
  }
  const pid = await start('echo owned-background & powershell.exe -NoProfile -Command "Start-Sleep -Seconds 12"')
  for (const name of ['get_process_output', 'kill_process']) {
    await assert.rejects(foreign[name].execute({ pid }, {}), /当前会话/)
  }
  for (let i = 0; i < 40; i++) {
    if ((await owned.get_process_output.execute({ pid, tail: 5 }, {})).includes('owned-background')) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.match(await owned.get_process_output.execute({ pid }, {}), /owned-background/)
  assert.match(await owned.kill_process.execute({ pid }, {}), /has been killed/)
  const shortPid = await start('echo completed-background')
  assert.match(await owned.get_process_output.execute({ pid: shortPid, wait: true }, {}), /completed-background/)
})
