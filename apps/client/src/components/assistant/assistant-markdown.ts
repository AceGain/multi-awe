import { createSerializedMarkdownParser } from 'comark/core'
import { autoCloseMarkdown } from 'comark/auto-close'
import security from 'comark/plugins/security'
import type { ComarkPlugin, MarkdownDocument, MarkdownExitPlugin, NodeTransform } from 'comark'
import type { StateBlock } from 'markdown-exit/core'

// Only consider a standalone object or array. Markdown links, reference definitions
// and prose containing braces still belong to the normal Markdown parser.
const jsonOpening = /^(?:\{[ \t]*(?:"|\}|$)|\[[ \t]*(?:"|\{|\[|\]|-?\d|true\b|false\b|null\b|$))/

function jsonExtent(state: StateBlock, line: number, end: number) {
  let depth = 0
  let quoted = false
  let last = line
  for (let row = line; row < end; row++) {
    const from = state.bMarks[row] + state.tShift[row]
    if (state.isEmpty(row)) continue
    // Blank lines are valid inside JSON. A new prose paragraph ends a truncated example.
    if (row > last + 1 && !/^(?:[\[\]{}",:\d-]|true\b|false\b|null\b)/.test(state.src.slice(from, state.eMarks[row]))) break
    last = row
    for (let i = from; i < state.eMarks[row]; i++) {
      const char = state.src[i]
      if (quoted) {
        if (char === '\\') i++
        else if (char === '"') quoted = false
      } else if (char === '"') quoted = true
      else if (char === '{' || char === '[') depth++
      else if (char === '}' || char === ']') {
        depth--
        if (depth === 0) return { last, close: i + 1 }
      }
    }
  }
  return { last, close: -1 }
}

function jsonBlocks(streaming: boolean): MarkdownExitPlugin {
  return md => {
    md.block.ruler.before('code', 'assistant-json', (state, line, end, silent) => {
      if (state.level !== 0 || (line > 0 && !state.isEmpty(line - 1))) return false
      const start = state.bMarks[line] + state.tShift[line]
      if (!jsonOpening.test(state.src.slice(start, state.eMarks[line]))) return false

      const { last, close } = jsonExtent(state, line, end)
      if (close !== -1 && (state.src.slice(close, state.eMarks[last]).trim() || (last + 1 < end && !state.isEmpty(last + 1)))) return false
      if (silent) return true
      const token = state.push('fence', 'code', 0)
      token.map = [line, last + 1]
      token.meta = { bareJson: true, complete: close !== -1 && (!streaming || last + 1 < end) }
      state.line = last + 1
      return true
    })
  }
}

// The block parser has already isolated fences and raw JSON. Only heal unfinished
// inline Markdown, so a partial JSON string or HTML example never gains characters.
const completeLastInline: MarkdownExitPlugin = md => {
  md.core.ruler.before('inline', 'assistant-streaming-inline', state => {
    for (let i = state.tokens.length - 1; i >= 0; i--) {
      const token = state.tokens[i]
      if (token.nesting === -1) continue
      if (token.type === 'inline') {
        token.content = autoCloseMarkdown(token.content, {
          syntax: false, htmlTags: false, dropTrailingOpeners: true, linkMode: 'text-only',
        })
      }
      break
    }
  })
}

const preserveCode: ComarkPlugin['markdownItPost'] = ({ markdown, tokens, reusableNodes }) => {
  if (!tokens.some(token => token.meta?.bareJson || token.type === 'fence' || token.type === 'code_block')) return
  const lines = markdown.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []
  for (const token of tokens) {
    if (!token.map) continue
    const [start, end] = token.map
    if (token.meta?.bareJson) {
      const block = lines.slice(start, end).join('').replace(/(?:\r\n|\r|\n)$/, '')
      const whole = tokens.length === 1 && !reusableNodes?.length && markdown.trim() === block.trim()
      const source = whole ? markdown : block
      if (token.meta.complete) {
        try {
          JSON.parse(source)
          token.info = 'json'
        } catch { /* An invalid JSON example stays a literal code block. */ }
      }
      token.content = source + '\n' // Comark removes the code token's structural newline.
    } else if (token.type === 'fence' || token.type === 'code_block') {
      let row = token.type === 'fence' ? start + 1 : start
      const bodyLines = token.content ? token.content.split('\n').length - Number(token.content.endsWith('\n')) : 0
      const closed = token.type === 'code_block' || row + bodyLines < end
      const source = closed ? token.content.replace(/\n$/, '') : token.content
      token.content = source.replace(/\n/g, () => lines[row++]?.match(/(?:\r\n|\r|\n)$/)?.[0] ?? '\n') + '\n'
    }
  }
}

const markdownSecurity = security({
  allowedTags: ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 's', 'del',
    'blockquote', 'ul', 'ol', 'li', 'br', 'hr', 'a', 'code', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  allowedProtocols: ['http', 'https'],
  allowDataImages: false,
  tagFallback: ([tag, attrs]) => tag === 'img' ? String(attrs.alt || attrs.src || '') : false,
})

export const responseNode: NodeTransform = ({ tag, node, props }) => {
  if (tag === 'pre') {
    const child = node[2]
    const source = Array.isArray(child) && typeof child[2] === 'string' ? child[2] : ''
    return { tag, props: { source, language: props.language } }
  }
  if (tag !== 'a') return
  if (typeof props.href !== 'string' || !/^https?:\/\//i.test(props.href)) return { tag: 'span', props: {} }
  return { tag, props: { href: props.href, title: props.title, target: '_blank', rel: 'noopener noreferrer' } }
}

function options(streaming: boolean) {
  return {
    headingIds: false as const,
    plugins: [{
      name: 'assistant-source',
      markdownItPlugins: streaming ? [jsonBlocks(true), completeLastInline] : [jsonBlocks(false)],
      markdownItPost: preserveCode,
    }, markdownSecurity],
  }
}

// comark/core enables neither raw HTML nor document-authored Vue components.
const liveOptions = options(true)
const finalOptions = options(false)

export function createResponseParser() {
  const final = createSerializedMarkdownParser(finalOptions)
  let live: typeof final | undefined
  return async (source: string, streaming = false): Promise<MarkdownDocument> => {
    if (/^\s*(?:<!doctype\s+html\b|<html(?:\s|>))/i.test(source) &&
      (/<\/html\s*>\s*$/i.test(source) || !/<\/html\s*>/i.test(source))) {
      return { nodes: [['pre', { language: 'html' }, ['code', {}, source]]], frontmatter: {}, meta: {} }
    }
    if (streaming) {
      live ??= createSerializedMarkdownParser(liveOptions)
      return live(source, { streaming: true })
    }
    live = undefined
    return final(source)
  }
}
