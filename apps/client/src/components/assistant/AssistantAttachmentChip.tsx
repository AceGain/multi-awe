import { useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Link } from '@astryxdesign/core/Link'
import { Download, File, Image, X } from 'lucide-react'
import { formatBytes } from '@multi-awe/shared'
import { isTextAttachment } from '@multi-awe/shared/assistant-attachments'
import type { AssistantAttachment } from '@/services/assistant-attachments'
import { useAssistantStore } from '@/stores/assistant'
import { useTranslate } from '@/i18n'

function AttachmentPreview({ file, onClose }: { file: AssistantAttachment; onClose: () => void }) {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const [preview, setPreview] = useState<{ url: string; text?: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void assistant.preview(file).then(url => {
      if (!active) return
      let text: string | undefined
      if (isTextAttachment(file.mediaType)) {
        const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0))
        text = new TextDecoder().decode(bytes)
      }
      setPreview({ url, text })
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : t('attachments.readFailed')) })
    return () => { active = false }
  }, [assistant, file.id])
  const close = (open: boolean) => { if (!open) onClose() }
  return <Dialog isOpen onOpenChange={close} width={576} maxHeight="calc(100dvh - 2rem)">
    <div className="flex max-h-[calc(100dvh-5rem)] min-h-0 flex-col gap-3 overflow-auto">
      <DialogHeader title={file.name} subtitle={file.mediaType + ' · ' + formatBytes(file.size)} onOpenChange={close} />
      {error ? <p className="text-destructive" role="alert">{error}</p> :
        !preview ? <p className="text-muted-foreground" role="status">{t('attachments.loading')}</p> :
        file.mediaType.startsWith('image/') ? <img src={preview.url} alt={file.name} className="mx-auto min-h-12 max-w-full object-scale-down" /> :
        preview.text !== undefined && <pre className="min-h-12 overflow-auto whitespace-pre-wrap break-all rounded-md border p-3 text-sm">{preview.text}</pre>}
      {preview && <div className="flex justify-end">
        <Link href={preview.url} download={file.name} isStandalone>
          <span className="inline-flex items-center gap-1"><Download size={14} aria-hidden="true" />{t('attachments.download')}</span>
        </Link>
      </div>}
    </div>
  </Dialog>
}

export default function AssistantAttachmentChip({ file, removable, disabled, onRemove, ...rest }: {
  file: AssistantAttachment
  removable?: boolean
  disabled?: boolean
  onRemove?: () => void
  'data-part'?: string
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const Icon = file.mediaType.startsWith('image/') ? Image : File
  return <div className="inline-flex min-w-0 max-w-full items-center gap-0.5" {...rest}>
    <Button label={t('attachments.preview', { name: file.name })} aria-haspopup="dialog" className="max-w-64 min-w-0"
      size="sm" icon={<Icon size={14} />} isDisabled={disabled} onClick={() => setOpen(true)}>
      <span className="truncate">{file.name}</span></Button>
    {removable && <IconButton variant="ghost" label={t('attachments.remove', { name: file.name })} icon={<X size={14} />} size="sm"
      isDisabled={disabled} onClick={onRemove} />}
    {open && <AttachmentPreview key={file.id} file={file} onClose={() => setOpen(false)} />}
  </div>
}
