import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { NativeSelect } from '@/components/ui/native-select'
import { ArrowUp, ChevronDown, LoaderCircle, Plus, Square } from 'lucide-react'
import { createCommandSource } from '@/lib/command-search'
import { attachmentAccept } from '@/services/assistant-attachments'
import type { Effort, PermissionMode } from '@/services/assistant-conversation'
import { useAssistantStore, type AssistantCatalogModel } from '@/stores/assistant'
import AssistantAttachmentChip from './AssistantAttachmentChip'
import { useTranslate } from '@/i18n'

const permissions = [
  { value: 'manual', label: 'assistant.requestApproval' },
  { value: 'auto', label: 'assistant.autoApproval' },
  { value: 'full', label: 'assistant.fullAccess' },
] as const

function ModelPicker({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const [catalog, setCatalog] = useState<AssistantCatalogModel[]>(() => {
    const ids = [assistant.activeModelId, assistant.model?.modelId].filter((id): id is string => !!id)
    return Array.from(new Set(ids), id => ({ id }))
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void assistant.listConversationModels(controller.signal).then(models => {
      if (!controller.signal.aborted) setCatalog(seeded => [...models, ...seeded.filter(m => !models.some(entry => entry.id === m.id))])
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : t('assistant.modelListFailed'))
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [assistant])
  const [query, setQuery] = useState('')
  const source = useMemo(() => createCommandSource(
    catalog.map(entry => ({ id: entry.id, label: entry.label ?? entry.id, showId: !!entry.label && entry.label !== entry.id })),
    { keywords: entry => [entry.id] },
  ), [catalog])
  const id = query.trim()
  const items = source.search(query)
  if (/^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,239}$/.test(id) && !catalog.some(item => item.id === id))
    items.unshift({ id, label: t('assistant.useModel', { model: id }), showId: false })
  return <DialogContent className="assistant-theme overflow-hidden p-0" showCloseButton={false}>
    <DialogTitle className="sr-only">{t('assistant.switchModel')}</DialogTitle>
    <DialogDescription className="sr-only">{t('assistant.selectModelHelp')}</DialogDescription>
    <Command shouldFilter={false} label={t('assistant.modelSearch')}>
      <CommandInput autoFocus value={query} onValueChange={setQuery} aria-label={t('assistant.modelSearch')} placeholder={t('assistant.modelSearchPlaceholder')} />
      <CommandList>
        {(loading || error) && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{loading ? t('assistant.readingModels') : error}</p>}
        <CommandEmpty>{t('assistant.noMatchingModels')}</CommandEmpty>
        {items.map(entry => <CommandItem key={entry.id} value={entry.id} onSelect={() => { assistant.selectModel(entry.id); onClose() }}>
          <span className="flex min-w-0 flex-col"><span className="truncate">{entry.label}</span>
            {entry.showId && <span className="truncate text-xs text-muted-foreground">{entry.id}</span>}</span>
        </CommandItem>)}
      </CommandList>
    </Command>
  </DialogContent>
}

export default function AssistantComposer({ onSend }: { onSend: () => void }) {
  const t = useTranslate()
  const assistant = useAssistantStore()
  const picker = useRef<HTMLInputElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const draft = assistant.draft
  // Let the IME own the DOM during composition. Only write external draft changes.
  useLayoutEffect(() => {
    const input = textarea.current
    if (input && !composing.current && input.value !== draft) input.value = draft
  }, [draft])
  const [modelOpen, setModelOpen] = useState(false)
  const locked = assistant.connecting || !assistant.model?.configured || assistant.busy || !!assistant.pending
  const reasoningLabel = assistant.reasoningMode === 'toggle' ? t('assistant.thinkingMode') : t('assistant.reasoningEffort')
  const efforts = assistant.effortOptions.map(item => {
    const level = t(item.label)
    return { value: item.id, label: assistant.reasoningMode === 'toggle' ? level : t('assistant.reasoningLabel', { level }) }
  })
  return <Dialog open={modelOpen} onOpenChange={setModelOpen}>
    <form className="@container/composer min-w-0" onSubmit={e => { e.preventDefault(); if (!composing.current && assistant.canSend) onSend() }}>
      <input ref={picker} type="file" hidden multiple accept={attachmentAccept} onChange={e => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        if (files.length) void assistant.attach(files)
      }} />
      <InputGroup className="rounded-[0.5rem] bg-card shadow-md/8 dark:bg-card">
        <InputGroupTextarea ref={textarea}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={e => {
            composing.current = false
            assistant.draft = e.currentTarget.value
          }}
          onChange={e => { if (!composing.current) assistant.draft = e.currentTarget.value }}
          aria-label={t('assistant.messageLabel')} rows={1} className="max-h-40 min-h-11 px-3.5 pt-3 pb-1"
          placeholder={assistant.hasPendingAction ? t('assistant.completePending') : t('assistant.messageLabel')}
          disabled={!assistant.sessionReady} onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            e.preventDefault()
            if (assistant.canSend) onSend()
          }} />
        {assistant.attachments.length > 0 && <InputGroupAddon align="block-start" className="max-h-24 flex-wrap overflow-y-auto px-3">
          {assistant.attachments.map(file => <AssistantAttachmentChip key={file.id} file={file} removable disabled={locked}
            onRemove={() => assistant.removeAttachment(file.id)} />)}
        </InputGroupAddon>}
        <InputGroupAddon align="block-end" className="composer-toolbar flex-wrap gap-1 px-2 pt-0 pb-2">
          <div className="flex items-center gap-0.5">
            <InputGroupButton data-composer-control aria-label={t('assistant.addAttachment')} title={t('assistant.addAttachment')}
              aria-haspopup="dialog" disabled={locked} aria-busy={assistant.uploading} onClick={() => picker.current?.click()}>
              {assistant.uploading ? <LoaderCircle className="animate-spin" /> : <Plus />}{t('assistant.attachments')}
            </InputGroupButton>
            <NativeSelect data-composer-control size="sm" aria-label={t('assistant.permissions')} value={assistant.permission}
              onChange={e => assistant.selectPermission(e.target.value as PermissionMode)} disabled={locked}>
              {permissions.map(item => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
            </NativeSelect>
          </div>
          <div className="ml-auto flex min-w-0 max-w-full items-center gap-0.5">
            <DialogTrigger asChild><InputGroupButton data-composer-control className="min-w-0 shrink" title={assistant.activeModelId}
              aria-label={t('assistant.switchModel')} disabled={locked}>
              <span className="max-w-[clamp(4rem,23cqi,12rem)] truncate">{assistant.activeModelId || t('assistant.defaultModel')}</span><ChevronDown />
            </InputGroupButton></DialogTrigger>
            <NativeSelect data-composer-control size="sm" aria-label={reasoningLabel} value={assistant.activeEffort}
              onChange={e => assistant.selectEffort(e.target.value as Effort)} disabled={locked || assistant.reasoningMode === 'none'}
              title={assistant.reasoningMode === 'none' ? t('assistant.noReasoning') : reasoningLabel}>
              {efforts.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </NativeSelect>
            {assistant.canStop ? <InputGroupButton size="icon-sm" variant="destructive" className="ml-1 rounded-[0.25rem]"
              aria-label={assistant.waitingForRuntime ? t('assistant.cancelSend') : assistant.generating ? t('assistant.stopGenerating') : t('assistant.stopLocal')}
              onClick={() => assistant.stop()}><Square /></InputGroupButton> :
              <InputGroupButton size="icon-sm" type="submit" variant="default" className="ml-1 rounded-[0.25rem]"
                aria-label={t('assistant.send')} disabled={!assistant.canSend}><ArrowUp /></InputGroupButton>}
          </div>
        </InputGroupAddon>
      </InputGroup>
      {(assistant.uploadError || assistant.storageError) &&
        <p role="alert" className="mt-1 max-h-16 overflow-auto px-2 py-1 text-sm text-destructive">{assistant.uploadError || assistant.storageError}</p>}
    </form>
    {modelOpen && <ModelPicker onClose={() => setModelOpen(false)} />}
  </Dialog>
}
