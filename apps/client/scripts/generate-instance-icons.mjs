import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import AntigravityColor from '@lobehub/icons/es/Antigravity/components/Color'
import Antigravity from '@lobehub/icons/es/Antigravity/components/Mono'
import ClaudeColor from '@lobehub/icons/es/Claude/components/Color'
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ChatGptSourceMark from '../src/components/ChatGptSourceMark.mjs'

const requireDesktop = createRequire(new URL('../../desktop/package.json', import.meta.url))
const tauri = requireDesktop.resolve('@tauri-apps/cli/tauri.js')
const output = fileURLToPath(new URL('../../../packages/engine/assets/lobe/', import.meta.url))
const sizes = [16, 20, 24, 30, 32, 36, 40, 44, 48, 60, 64, 72, 80, 96, 128, 256]
// Preserve the original masks and cache keys used by custom-colored profiles.
const neutral = '#767676'
const brands = [
  { name: 'chatgpt', mark: OpenAI, color: neutral },
  { name: 'chatgpt-source', mark: ChatGptSourceMark },
  { name: 'antigravity', mark: Antigravity, color: neutral },
  { name: 'antigravity-source', mark: AntigravityColor },
  { name: 'claude', mark: ClaudeColor },
]

function encodeIcon(frames) {
  const directory = Buffer.alloc(6 + 16 * frames.length)
  directory.writeUInt16LE(1, 2) // ICONDIR type: icon
  directory.writeUInt16LE(frames.length, 4)
  let offset = directory.length
  frames.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16
    // A zero width or height represents 256 pixels in an ICONDIRENTRY.
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(png.length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += png.length
  })
  return Buffer.concat([directory, ...frames.map(frame => frame.png)])
}

async function renderIcon(temp, { name, mark, color }) {
  const source = join(temp, name + '.svg')
  const pngDir = join(temp, name)
  const svg = renderToStaticMarkup(createElement(mark, { size: 256, fill: color }))
  await writeFile(source, svg)
  execFileSync(process.execPath, [tauri, 'icon', source, '--output', pngDir, ...sizes.flatMap(size => ['--png', String(size)])],
    { stdio: 'inherit', windowsHide: true })
  const frames = await Promise.all(sizes.map(async size => {
    const png = await readFile(join(pngDir, size + 'x' + size + '.png'))
    if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size || png[24] !== 8 || png[25] !== 6) {
      throw new Error('Expected an 8-bit RGBA PNG for ' + name + ' at ' + size + 'px')
    }
    return { size, png }
  }))
  return encodeIcon(frames)
}

const args = process.argv.slice(2)
const check = args.length === 1 && args[0] === '--check'
if (args.length > 0 && !check) throw new Error('Usage: generate-instance-icons.mjs [--check]')

const temp = await mkdtemp(join(tmpdir(), 'multiawe-instance-icons-'))
try {
  if (!check) await mkdir(output, { recursive: true })
  for (const brand of brands) {
    const bytes = await renderIcon(temp, brand)
    const path = join(output, brand.name + '.ico')
    if (check) {
      const existing = await readFile(path)
      if (!existing.equals(bytes)) throw new Error('Regenerate the instance icon: ' + path)
    } else {
      await writeFile(path, bytes)
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}
