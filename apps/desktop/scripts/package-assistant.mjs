import { access, copyFile, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const staging = join(desktop, 'dist', 'assistant-server')
const resources = join(desktop, 'src-tauri', 'assistant-runtime')
const nodeLicense = join(dirname(process.execPath), 'LICENSE')
const target = process.env.TAURI_ENV_ARCH
const targetArchitectures = { x86_64: 'x64', aarch64: 'arm64', i686: 'ia32' }
const targetArchitecture = targetArchitectures[target] ?? target

if (process.platform !== 'win32' || (targetArchitecture && targetArchitecture !== process.arch)) {
  throw new Error('Use a Windows Node.js installation that matches the Tauri target architecture.')
}

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 13)) {
  throw new Error('The MultiAWE assistant requires Node.js 22.13 or later.')
}

function assertInsideDesktop(path) {
  const relativePath = relative(desktop, path)
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw new Error('Assistant build directories must stay inside the desktop workspace.')
  }
}

async function removeGeneratedDirectory(path) {
  const absolutePath = resolve(path)
  assertInsideDesktop(absolutePath)
  assertInsideDesktop(await realpath(dirname(absolutePath)))
  const existing = await lstat(absolutePath).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!existing) return
  if (!existing.isDirectory() || existing.isSymbolicLink()) {
    throw new Error('Expected a real assistant build directory.')
  }
  await rm(absolutePath, { recursive: true })
}

const step = process.argv[2]
if (step === 'prepare') {
  await access(nodeLicense)
  await mkdir(dirname(staging), { recursive: true })
  await removeGeneratedDirectory(staging)
} else if (step === 'install') {
  assertInsideDesktop(await realpath(staging))
  await access(join(staging, 'dist', 'index.mjs'))
  await access(join(staging, 'node_modules'))
  await mkdir(resources, { recursive: true })
  assertInsideDesktop(await realpath(resources))
  const packagedServer = join(resources, 'server')
  await removeGeneratedDirectory(packagedServer)
  await rename(staging, packagedServer)
  await copyFile(process.execPath, join(resources, 'node.exe'))
  await copyFile(nodeLicense, join(resources, 'node-license.txt'))
  const licenses = join(resources, 'licenses')
  await mkdir(licenses, { recursive: true })
  assertInsideDesktop(await realpath(licenses))
  for (const [source, name] of [
    ['../../LICENSE', 'multiawe'],
    ['src-tauri/nsis/TAURI-LICENSE-MIT', 'tauri-installer'],
    ['../client/public/licenses/astryx.txt', 'astryx'],
    ['../client/public/licenses/lobe-icons.txt', 'lobe-icons'],
    ['../client/node_modules/@fontsource-variable/geist/LICENSE', 'geist'],
    ['../client/node_modules/@fontsource-variable/inter/LICENSE', 'inter'],
  ]) {
    await copyFile(resolve(desktop, source), join(licenses, `${name}.txt`))
  }
} else {
  throw new Error('Expected the assistant packaging step prepare or install.')
}
