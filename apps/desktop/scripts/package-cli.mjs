import { copyFile, mkdir, mkdtemp, realpath, rename, rm, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { version } from '../../../package.json'

const desktop = await realpath(join(import.meta.dir, '..'))
const tauri = join(desktop, 'src-tauri')
const resources = join(tauri, 'cli-resources')
const target = 'x86_64-pc-windows-msvc'
const build = Bun.spawnSync(['cargo', 'build', '--locked', '--release', '--target', target, '-p', 'mawe'], {
  cwd: desktop, stdout: 'inherit', stderr: 'inherit',
})
if (build.exitCode) process.exit(build.exitCode)
const binary = join(tauri, 'target', target, 'release/mawe.exe')
const probe = Bun.spawnSync([binary, 'version', '--json'])
if (probe.exitCode || JSON.parse(probe.stdout.toString()).data.version !== version) throw new Error('CLI version mismatch')
await mkdir(resources, { recursive: true })
if ((await lstat(resources)).isSymbolicLink() || await realpath(resources) !== resources) throw new Error('Unexpected CLI path')
const staging = await mkdtemp(join(tauri, '.cli-'))
const next = join(staging, 'payload')
const previous = join(staging, 'previous')
// Windows can briefly retain handles to a recently executed or scanned CLI.
async function swapDirectory(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to) }
    catch (error) {
      if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      await Bun.sleep(50 * 2 ** attempt)
    }
  }
}
let backup = false
try {
  for (const dir of ['cli', 'skills/multiawe/references', 'licenses']) await mkdir(join(next, dir), { recursive: true })
  const cli = join(next, 'cli/mawe.exe')
  await copyFile(binary, cli)
  // Tauri signs the manager and installer. Our CLI is a staged resource.
  if (process.env.MULTIAWE_RELEASE_CLI_SIGN) {
    const signer = JSON.parse(process.env.MULTIAWE_RELEASE_CLI_SIGN)
    const argv = typeof signer === 'string' ? signer.trim().split(/\s+/) : [signer.cmd, ...signer.args]
    if (!argv.some(arg => arg.includes('%1'))) throw new Error('Missing %1 in signing command')
    const signed = Bun.spawnSync(argv.map(arg => arg.replaceAll('%1', () => cli)), { stdout: 'inherit', stderr: 'inherit' })
    if (signed.exitCode !== 0) throw new Error('CLI signing failed')
  }
  for (const file of ['SKILL.md', 'references/commands.md', 'references/workflows.md', 'references/errors.md']) {
    await copyFile(join(desktop, '../../skills/multiawe', file), join(next, 'skills/multiawe', file))
  }
  for (const [source, name] of [
    ['../../LICENSE', 'multiawe'],
    ['src-tauri/nsis/TAURI-LICENSE-MIT', 'tauri-installer'],
    ['../client/public/licenses/astryx.txt', 'astryx'],
    ['../client/public/licenses/lobe-icons.txt', 'lobe-icons'],
    ['../client/node_modules/@fontsource-variable/geist/LICENSE', 'geist'],
    ['../client/node_modules/@fontsource-variable/inter/LICENSE', 'inter'],
  ]) await copyFile(resolve(desktop, source), join(next, 'licenses', name + '.txt'))
  await swapDirectory(resources, previous)
  backup = true
  try { await swapDirectory(next, resources) }
  catch (error) {
    await swapDirectory(previous, resources)
    backup = false
    throw error
  }
  backup = false
} finally {
  if (!backup) await rm(staging, { recursive: true, maxRetries: 5 })
}
