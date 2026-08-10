const mediaTypes: Record<string, string> = {
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
}

export type AssistantAttachment = { id: string; name: string; mediaType: string; size: number }

export const attachmentAccept = Object.keys(mediaTypes).map(extension => `.${extension}`).join(',')
export const maxAttachmentsPerMessage = 4
export const maxAttachmentBytesPerMessage = 16 * 1024 * 1024
export const maxAttachmentBytes = 8 * 1024 * 1024
export const maxTextAttachmentBytes = 1024 * 1024

export function attachmentMediaType(name: string): string | undefined {
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
  return extension && Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : undefined
}

export function isTextAttachment(mediaType: string) {
  return mediaType.startsWith('text/') || mediaType === 'application/json'
}

export function attachmentValidationError(name: string, size: number): string | undefined {
  const mediaType = attachmentMediaType(name)
  if (!name.trim() || name.length > 255 || /[\\/:\u0000-\u001f\u007f]/u.test(name)) return '附件名称无效。'
  if (!mediaType) return '支持 TXT、Markdown、日志、CSV、JSON、PNG、JPEG、WebP 和 PDF 附件。'
  if (size === 0) return '附件为空，请选择有内容的文件。'
  if (size > maxAttachmentBytes) return '单个附件不可超过 8 MiB。'
  if (isTextAttachment(mediaType) && size > maxTextAttachmentBytes) return '单个文本附件不可超过 1 MiB。'
}
