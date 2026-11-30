import {
  attachmentValidationError, type AssistantAttachment,
} from '@multi-awe/shared/assistant-attachments'
import { translate as t } from '@/i18n'

export {
  attachmentAccept, maxAttachmentsPerMessage, maxAttachmentBytesPerMessage, type AssistantAttachment,
} from '@multi-awe/shared/assistant-attachments'

type AssistantFetch = (path: string, init?: RequestInit) => Promise<Response>

function endpoint(sessionId: string, id?: string) {
  const session = '/api/assistant/attachments/' + encodeURIComponent(sessionId)
  return id === undefined ? session : session + '/' + encodeURIComponent(id)
}

export async function uploadAttachment(fetcher: AssistantFetch, sessionId: string, file: File): Promise<AssistantAttachment> {
  const error = attachmentValidationError(file.name, file.size)
  if (error) throw new Error(error)
  const query = new URLSearchParams({ name: file.name })
  const response = await fetcher(`${endpoint(sessionId)}?${query}`, { method: 'POST', body: file })
  return response.json()
}

export async function deleteAttachment(fetcher: AssistantFetch, sessionId: string, id: string) {
  await fetcher(endpoint(sessionId, id), { method: 'DELETE' })
}

export async function clearAttachments(fetcher: AssistantFetch, sessionId: string) {
  await fetcher(endpoint(sessionId), { method: 'DELETE' })
}

export async function loadAttachmentPreview(fetcher: AssistantFetch, sessionId: string, id: string): Promise<string> {
  const response = await fetcher(endpoint(sessionId, id))
  const data = await response.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(t('attachments.previewFailed')))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(data)
  })
}
