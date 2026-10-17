import { useEffect, useMemo, useRef, useState } from 'react'
import type { GrammarState } from 'shiki/core'
import { Card } from '@astryxdesign/core/Card'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Check, Copy } from 'lucide-react'
import { loadHighlighter, type Highlighter, type HighlightedToken } from './highlighter'
import { useTranslate } from '@/i18n'

function createTokenizer(highlighter: Highlighter | null) {
  let prefix = ''
  let lines: HighlightedToken[][] = []
  let state: GrammarState | undefined
  return (source: string) => {
    const code = source.endsWith('\n') ? source.slice(0, -1) : source
    if (!highlighter) return code.split('\n').map(line => [{ content: line }] as HighlightedToken[])
    if (!code.startsWith(prefix)) { prefix = ''; lines = []; state = undefined }
    const end = code.lastIndexOf('\n') + 1
    if (end > prefix.length) {
      const next = highlighter.highlight(code.slice(prefix.length, end - 1), state)
      prefix = code.slice(0, end)
      lines = [...lines, ...next.lines]
      state = next.state
    }
    return [...lines, highlighter.highlight(code.slice(end), state).lines[0] ?? []]
  }
}

async function copySource(source: string) {
  try {
    await navigator.clipboard.writeText(source)
    return true
  } catch {
    const input = document.createElement('textarea')
    const previous = document.activeElement
    input.value = source
    input.style.cssText = 'position:fixed;left:-9999px;top:0'
    document.body.append(input)
    input.select()
    try { return document.execCommand('copy') }
    finally { input.remove(); if (previous instanceof HTMLElement) previous.focus({ preventScroll: true }) }
  }
}

export default function AssistantCodeBlock({ source, language = '' }: { source: string; language?: string }) {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<{ language: string; highlighter: Highlighter | null }>()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; clearTimeout(timer.current) }
  }, [])
  useEffect(() => {
    let active = true
    void loadHighlighter(language).then(highlighter => { if (active) setLoaded({ language, highlighter }) }).catch(() => {})
    return () => { active = false }
  }, [language])
  const highlighter = loaded?.language === language ? loaded.highlighter : null
  const tokenize = useMemo(() => createTokenizer(highlighter), [highlighter])
  const lines = useMemo(() => tokenize(source), [tokenize, source])
  return <Card padding={0} className="min-w-0 overflow-hidden">
    <div className="flex items-center justify-between gap-2 px-3 pt-1">
      <span className="text-xs text-muted-foreground">{language || t('assistant.plainText')}</span>
      <IconButton label={copied ? t('assistant.copied') : t('assistant.copySource')} tooltip={t('assistant.copySource')} size="sm" variant="ghost"
        icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={async () => {
          if (!await copySource(source) || !mounted.current) return
          clearTimeout(timer.current)
          setCopied(true)
          timer.current = setTimeout(() => setCopied(false), 2000)
        }} />
      <span className="sr-only" aria-live="polite">{copied ? t('assistant.copied') : ''}</span>
    </div>
    <pre dir="ltr" tabIndex={0} className="min-w-0 overflow-auto px-3 pb-3 font-mono text-xs leading-relaxed select-text">
      <code data-slot="code-block-code">{lines.map((line, index) => <span key={index}>
        {line.map((token, i) => <span key={i} style={token.htmlStyle} className="text-(--shiki-light) dark:text-(--shiki-dark)">{token.content}</span>)}
        {index < lines.length - 1 ? '\n' : null}
      </span>)}</code>
    </pre>
  </Card>
}
