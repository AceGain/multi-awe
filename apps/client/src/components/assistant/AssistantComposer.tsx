import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CommandPalette } from '@astryxdesign/core/CommandPalette'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Selector } from '@astryxdesign/core/Selector'
import { TextArea } from '@astryxdesign/core/TextArea'
import { ArrowUp, ChevronDown, LoaderCircle, Plus, Square } from 'lucide-react'
import CommandSearchInput from '@/components/CommandSearchInput'
import { createCommandSource } from '@/lib/command-search'
import { attachmentAccept } from '@/services/assistant-attachments'
import type { Effort, PermissionMode } from '@/services/assistant-conversation'
import { useAssistantStore, type AssistantCatalogModel } from '@/stores/assistant'
import AssistantAttachmentChip from './AssistantAttachmentChip'

const permissions = [
  { value: 'manual', label: '请求审批' }, { value: 'auto', label: '自动审批' }, { value: 'full', label: '完全访问' },
]

function ModelPicker({ onClose }: { onClose: () => void }) {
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
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '获取模型列表失败。')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [assistant])
  const source = useMemo(() => {
    const items = catalog.map(entry => ({ id: entry.id, label: entry.label ?? entry.id, showId: !!entry.label && entry.label !== entry.id }))
    const source = createCommandSource(items, { keywords: entry => [entry.id] })
    return {
      bootstrap: source.bootstrap,
      search: (query: string) => {
        const id = query.trim()
        const matches = source.search(query)
        if (/^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,239}$/.test(id) && !items.some(item => item.id === id))
          return [{ id, label: '使用 ' + id, showId: false }, ...matches]
        return matches
      },
    }
  }, [catalog])
  return <CommandPalette isOpen label="切换模型" searchSource={source} value={assistant.activeModelId}
    onValueChange={id => assistant.selectModel(id)} onOpenChange={open => { if (!open) onClose() }}
    input={<CommandSearchInput placeholder="搜索或输入模型 ID…" label="搜索或输入模型 ID" />}
    emptyBootstrapText="没有匹配的模型" emptySearchText="没有匹配的模型"
    footer={<div className="px-3 py-2 text-sm text-muted-foreground">{loading || error ?
      <p role="status">{loading ? '正在读取模型列表…' : error}</p> : '从供应商列表选择，或输入模型 ID。'}</div>}
    renderItem={entry => <span className="flex min-w-0 flex-col"><span className="truncate">{entry.label}</span>
      {entry.showId && <span className="truncate text-xs text-muted-foreground">{entry.id}</span>}</span>} />
}

export default function AssistantComposer({ onSend }: { onSend: () => void }) {
  const assistant = useAssistantStore()
  const picker = useRef<HTMLInputElement>(null)
  const [modelOpen, setModelOpen] = useState(false)
  const locked = assistant.connecting || !assistant.model?.configured || assistant.busy || !!assistant.pending
  const reasoningLabel = assistant.reasoningMode === 'toggle' ? '思考模式' : '推理强度'
  const efforts = assistant.effortOptions.map(item => ({ value: item.id, label: assistant.reasoningMode === 'toggle' ? item.label : '推理 · ' + item.label }))
  return <>
    <form className="@container/composer min-w-0" onSubmit={e => { e.preventDefault(); if (assistant.canSend) onSend() }}>
      <input ref={picker} type="file" hidden multiple accept={attachmentAccept} onChange={e => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        if (files.length) void assistant.attach(files)
      }} />
      <Card padding={2} className="assistant-composer">
        {assistant.attachments.length > 0 && <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto px-1">
          {assistant.attachments.map(file => <AssistantAttachmentChip key={file.id} file={file} removable disabled={locked}
            onRemove={() => assistant.removeAttachment(file.id)} />)}
        </div>}
        <div onKeyDown={e => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          e.preventDefault()
          if (assistant.canSend) onSend()
        }}>
          <TextArea value={assistant.draft} onChange={text => { assistant.draft = text }} label="发给助手的指令" isLabelHidden
            rows={1} width="100%" placeholder={assistant.hasPendingAction ? '请先完成对话中的操作' : '发给助手的指令'}
            controlStyle={{ maxHeight: '10rem', minHeight: '2.75rem', fieldSizing: 'content', resize: 'none' }} isDisabled={!assistant.sessionReady} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <Button label="附件" aria-label="添加附件" aria-haspopup="dialog" tooltip="添加附件" size="sm" variant="ghost" isDisabled={locked}
              aria-busy={assistant.uploading} icon={assistant.uploading ? <LoaderCircle size={14} className="animate-spin" /> : <Plus size={14} />}
              onClick={() => picker.current?.click()} />
            <Selector label="权限" isLabelHidden size="sm" options={permissions} value={assistant.permission}
              onChange={value => assistant.selectPermission(value as PermissionMode)} isDisabled={locked} width="auto" />
          </div>
          <div className="ml-auto flex min-w-0 max-w-full items-center gap-1">
            <Button label="切换模型" size="sm" variant="ghost" tooltip={assistant.activeModelId} aria-label="切换模型" aria-haspopup="dialog"
              aria-expanded={modelOpen} isDisabled={locked} endContent={<ChevronDown size={14} />} onClick={() => setModelOpen(true)}>
              <span className="max-w-[clamp(4rem,23cqi,12rem)] truncate">{assistant.activeModelId || '默认模型'}</span>
            </Button>
            <Selector label={reasoningLabel} isLabelHidden size="sm" options={efforts} value={assistant.activeEffort}
              onChange={value => assistant.selectEffort(value as Effort)} isDisabled={locked || assistant.reasoningMode === 'none'}
              disabledMessage={assistant.reasoningMode === 'none' ? '当前模型未提供推理强度设置' : undefined} width="auto" />
            {assistant.canStop ? <IconButton label={assistant.waitingForRuntime ? '取消发送' : assistant.generating ? '停止生成' : '停止本机操作'}
              size="sm" variant="destructive" icon={<Square size={15} />} onClick={() => assistant.stop()} /> :
              <IconButton label="发送" size="sm" variant="primary" type="submit" icon={<ArrowUp size={15} />} isDisabled={!assistant.canSend} />}
          </div>
        </div>
      </Card>
      {(assistant.uploadError || assistant.storageError) &&
        <p role="alert" className="mt-1 max-h-16 overflow-auto px-2 py-1 text-sm text-destructive">{assistant.uploadError || assistant.storageError}</p>}
    </form>
    {modelOpen && <ModelPicker onClose={() => setModelOpen(false)} />}
  </>
}
