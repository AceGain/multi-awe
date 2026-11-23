import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { getProviderConfig, modelSupportsAttachments } from '@mastra/core/llm'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import {
  attachmentMediaType, attachmentValidationError, isTextAttachment, maxAttachmentBytes,
  maxAttachmentBytesPerMessage, maxAttachmentsPerMessage, type AssistantAttachment,
} from '@multi-awe/shared/assistant-attachments'

export type AttachmentModel = {
  model: string
  provider: string
  modelId: string
  api?: 'chat' | 'responses' | 'anthropic-messages'
  baseUrl?: string
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function checkedId(value: string) {
  if (!uuid.test(value)) throw new HTTPException(400, { message: '附件或会话标识无效。' })
  return value
}

export function isAttachmentRoute(path: string, method: string) {
  const parts = path.split('/')
  if (parts.slice(0, 4).join('/') !== '/api/assistant/attachments' || !uuid.test(parts[4] ?? '')) return false
  if (parts.length === 5) return method === 'POST' || method === 'DELETE'
  return parts.length === 6 && uuid.test(parts[5]) && (method === 'GET' || method === 'DELETE')
}

function validateContents(bytes: Buffer, mediaType: string) {
  if (isTextAttachment(mediaType)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new HTTPException(415, { message: '文本附件必须使用 UTF-8 编码。' })
    }
    if (bytes.includes(0)) throw new HTTPException(415, { message: '文本附件含有二进制内容。' })
    return
  }
  const signatures: Record<string, Buffer> = {
    'image/png': Buffer.from('89504e470d0a1a0a', 'hex'),
    'image/jpeg': Buffer.from('ffd8ff', 'hex'),
    'image/webp': Buffer.from('RIFF'),
    'application/pdf': Buffer.from('%PDF-'),
  }
  const signature = signatures[mediaType]
  if (!signature || !bytes.subarray(0, signature.length).equals(signature)
      || (mediaType === 'image/webp' && bytes.toString('ascii', 8, 12) !== 'WEBP')) {
    throw new HTTPException(415, { message: '附件内容与文件扩展名不符。' })
  }
}

function validateModel(attachment: AssistantAttachment, model: AttachmentModel) {
  if (isTextAttachment(attachment.mediaType)) return
  const canonicalProvider = model.api === 'anthropic-messages' ? 'anthropic' : 'openai'
  const candidates = [model.model]
  if (model.api && canonicalProvider !== model.provider) candidates.push(`${canonicalProvider}/${model.modelId}`)
  const recognized = candidates.find(id => {
    const separator = id.indexOf('/')
    return getProviderConfig(id.slice(0, separator))?.models.includes(id.slice(separator + 1))
  })
  const supported = recognized ? modelSupportsAttachments(recognized) : undefined
  if (attachment.mediaType === 'application/pdf') {
    const protocol = model.api ?? (!model.baseUrl && model.provider === 'anthropic' ? 'anthropic-messages'
      : !model.baseUrl && model.provider === 'openai' ? 'responses' : undefined)
    if (!supported || (protocol !== 'anthropic-messages' && protocol !== 'responses')) {
      throw new HTTPException(422, { message: `当前模型或协议未启用 PDF 输入，请移除「${attachment.name}」或切换模型。` })
    }
  } else if (supported === false) {
    throw new HTTPException(422, { message: `当前模型不支持图片，请移除「${attachment.name}」或切换模型。` })
  }
}

export function createAttachmentStore(root = resolve('attachments')) {
  const routes = new Hono()
  const sessionPath = (sessionId: string) => join(root, checkedId(sessionId))
  const pathFor = (sessionId: string, id: string) => join(sessionPath(sessionId), checkedId(id))

  async function read(sessionId: string, id: string) {
    const path = pathFor(sessionId, id)
    let record: Buffer
    try {
      record = await readFile(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HTTPException(404, { message: '附件已删除或不属于当前会话，请重新选择。' })
      }
      throw error
    }
    const separator = record.indexOf(10)
    if (separator < 1 || separator > 4096) throw new Error('本机附件记录已损坏。')
    const metadata = JSON.parse(record.toString('utf8', 0, separator)) as AssistantAttachment
    const bytes = record.subarray(separator + 1)
    if (metadata.id !== id || typeof metadata.name !== 'string' || attachmentMediaType(metadata.name) !== metadata.mediaType
        || metadata.size !== bytes.length || attachmentValidationError(metadata.name, metadata.size)) {
      throw new Error('本机附件记录已损坏。')
    }
    return { metadata, bytes }
  }

  async function clear(sessionId: string) {
    await rm(sessionPath(sessionId), { force: true, recursive: true })
  }

  async function resolveFiles(sessionId: string, ids: readonly string[], model: AttachmentModel) {
    if (ids.length > maxAttachmentsPerMessage || new Set(ids).size !== ids.length) {
      throw new HTTPException(400, { message: '每条消息最多可附 4 个不同的文件。' })
    }
    const files: Array<{ data: string; mediaType: string; filename: string }> = []
    let total = 0
    for (const id of ids) {
      const { metadata, bytes } = await read(sessionId, id)
      total += metadata.size
      if (total > maxAttachmentBytesPerMessage) throw new HTTPException(413, { message: '每条消息的附件总量不可超过 16 MiB。' })
      validateModel(metadata, model)
      files.push({
        data: isTextAttachment(metadata.mediaType) ? bytes.toString('utf8') : `data:${metadata.mediaType};base64,${bytes.toString('base64')}`,
        mediaType: metadata.mediaType,
        filename: metadata.name,
      })
    }
    return files
  }

  routes.onError((error, c) => error instanceof HTTPException
    ? c.json({ error: error.message }, error.status)
    : c.json({ error: '无法访问本机附件，请检查助手目录。' }, 500))

  routes.post('/:sessionId', bodyLimit({
    maxSize: maxAttachmentBytes,
    onError: c => c.json({ error: '单个附件不可超过 8 MiB。' }, 413),
  }), async c => {
    const directory = sessionPath(c.req.param('sessionId'))
    const name = c.req.query('name') ?? ''
    const bytes = Buffer.from(await c.req.arrayBuffer())
    const error = attachmentValidationError(name, bytes.length)
    if (error) throw new HTTPException(400, { message: error })
    const mediaType = attachmentMediaType(name)!
    validateContents(bytes, mediaType)
    const id = randomUUID()
    const metadata: AssistantAttachment = { id, name, mediaType, size: bytes.length }
    const path = join(directory, id)
    const pending = path + '.tmp'
    await mkdir(directory, { recursive: true })
    try {
      // Commit the metadata and bytes together so an interrupted upload is never returned by ID.
      await writeFile(pending, Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), bytes]), { flag: 'wx' })
      await rename(pending, path)
    } finally {
      await rm(pending, { force: true })
    }
    return c.json(metadata, 201)
  })

  routes.get('/:sessionId/:id', async c => {
    const { metadata, bytes } = await read(c.req.param('sessionId'), c.req.param('id'))
    c.header('Content-Type', metadata.mediaType)
    c.header('Cache-Control', 'no-store')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Content-Disposition', 'attachment')
    return c.body(Uint8Array.from(bytes))
  })
  routes.delete('/:sessionId/:id', async c => {
    await rm(pathFor(c.req.param('sessionId'), c.req.param('id')), { force: true })
    return c.body(null, 204)
  })
  routes.delete('/:sessionId', async c => {
    await clear(c.req.param('sessionId'))
    return c.body(null, 204)
  })

  return { routes, resolveFiles, clear }
}
