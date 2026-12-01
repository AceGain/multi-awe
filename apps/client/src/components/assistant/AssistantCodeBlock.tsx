import { Button } from '@/components/ui/button'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { GrammarState } from 'shiki/core'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from '@/components/ui/code-block'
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
  return <CodeBlock size="sm">
    <CodeBlockHeader>
      <CodeBlockTitle>{language || t('assistant.plainText')}</CodeBlockTitle>
      <CodeBlockActions><Button size="icon-xs" variant="ghost"
        onClick={async () => {
          if (!await copySource(source) || !mounted.current) return
          clearTimeout(timer.current)
          setCopied(true)
          timer.current = setTimeout(() => setCopied(false), 2000)
        }} type="button" aria-label={copied ? t('assistant.copied') : t('assistant.copySource')}
        title={t('assistant.copySource')}>{copied ? <Check size={14} /> : <Copy size={14} />}</Button></CodeBlockActions>
      <span className="sr-only" aria-live="polite">{copied ? t('assistant.copied') : ''}</span>
    </CodeBlockHeader>
    <CodeBlockContent className="select-text">{lines.map((line, index) => <CodeBlockLine key={index}>
      {line.map((token, i) => <span key={i} style={token.htmlStyle} className="text-(--shiki-light) dark:text-(--shiki-dark)">{token.content}</span>)}
    </CodeBlockLine>)}</CodeBlockContent>
  </CodeBlock>
}
