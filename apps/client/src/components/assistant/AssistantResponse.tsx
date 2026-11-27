import { useEffect, useState, type ComponentProps } from 'react'
import { MarkdownDocument } from '@comark/react'
import type { MarkdownDocument as ParsedDocument } from 'comark'
import AssistantCodeBlock from './AssistantCodeBlock'
import { createResponseParser, responseNode } from './assistant-markdown'

function MarkdownTable(props: ComponentProps<'table'>) {
  return <div className="min-w-0 overflow-x-auto"><table className="w-full text-sm" {...props} /></div>
}
const components = { pre: AssistantCodeBlock, table: MarkdownTable }

export default function AssistantResponse({ text, streaming }: { text: string; streaming: boolean }) {
  const [parse] = useState(createResponseParser)
  const [doc, setDoc] = useState<ParsedDocument>()
  useEffect(() => {
    let active = true
    void parse(text, streaming).then(next => { if (active) setDoc(next) }).catch(() => { if (active) setDoc(undefined) })
    return () => { active = false }
  }, [parse, text, streaming])
  return doc ? <MarkdownDocument value={doc} components={components} transformNode={responseNode} className="typeset typeset-chat min-w-0 text-sm leading-relaxed" /> :
    <p className="break-words whitespace-pre-wrap text-sm leading-relaxed">{text}</p>
}
