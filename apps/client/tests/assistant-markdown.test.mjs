import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarkdownDocument } from '@comark/react'
import { createResponseParser, responseNode } from '../src/components/assistant/assistant-markdown.ts'

const fence = '```'
const sourceOf = node => node[2][2]
const tags = doc => doc.nodes.map(node => node[0])

test('mixed Markdown, HTML and JSON preserve block order and literal code', async () => {
  const json = '{ "label": "**raw** <b>A</b>", "id": 9007199254740993 }'
  const html = '<section data-id="A">hello</section>'
  const text = ['## Status', '', '- **ready**', '', '| A | B |', '| - | - |', '| 1 | 2 |', '',
    fence + 'json', json, fence, '', fence + 'html', html, fence, '', 'Use <b>literally</b>.'].join('\n')
  const doc = await createResponseParser()(text)
  assert.deepEqual(tags(doc), ['h2', 'ul', 'table', 'pre', 'pre', 'p'])
  assert.deepEqual(doc.nodes.slice(3, 5).map(sourceOf), [json, html])
  assert.equal(doc.nodes[5][2], 'Use <b>literally</b>.')
})

test('bare JSON is recognized before inline Markdown and retains exact source including whitespace', async () => {
  const parse = createResponseParser()
  const raw = ' \r\n{\r\n  "nested": [\r\n\r\n    "**value**"\r\n  ],\r\n  "literal": "\\" ] }",\r\n  "id": 9876543210987654321\r\n}\r\n '
  const prefix = 'See [docs][ref].\r\n\r\n'
  const suffix = '\r\n\r\n[ref]: https://example.org'
  const mixed = await parse(prefix + raw.trim() + suffix)
  assert.deepEqual(tags(mixed), ['p', 'pre'])
  assert.equal(mixed.nodes[0][3][1].href, 'https://example.org')
  assert.equal(mixed.nodes[1][1].language, 'json')
  assert.equal(sourceOf(mixed.nodes[1]), raw.trim())
  assert.equal(sourceOf((await parse(raw)).nodes[0]), raw)
  assert.equal(sourceOf((await parse(raw.trim() + suffix)).nodes[0]), raw.trim())
})

test('stream completion only changes presentation and interrupted JSON remains literal', async () => {
  const parse = createResponseParser()
  const source = '{"x":["**one**", "<b>", 9007199254740993]}'
  for (let end = 1; end <= source.length; end++) {
    const partial = source.slice(0, end)
    const node = (await parse(partial, true)).nodes[0]
    assert.equal(node[0], 'pre')
    assert.equal(sourceOf(node), partial)
  }
  const finished = (await parse(source)).nodes[0]
  assert.equal(finished[1].language, 'json')
  assert.equal(sourceOf(finished), source)
  const broken = '{"x": [\n\n  "**unfinished**"'
  const stopped = await parse(broken + '\n\n## Next')
  assert.deepEqual(tags(stopped), ['pre', 'h2'])
  assert.equal(sourceOf(stopped.nodes[0]), broken)
  const invalid = (await parse('{"x":}')).nodes[0]
  assert.equal(invalid[1].language, undefined)
  assert.equal(sourceOf(invalid), '{"x":}')
})

test('fences take precedence over JSON, including nested Markdown and an interrupted code line', async () => {
  const parse = createResponseParser()
  const example = '{"a":"**text**"}\r\n\r\n' + fence + 'html\r\n<p>demo</p>\r\n' + fence
  const wrapped = fence + '`markdown\r\n' + example + '\r\n' + fence + '`'
  assert.equal(sourceOf((await parse(wrapped)).nodes[0]), example)
  const partial = '{\r\n  "a":\r\n'
  for (const live of [true, false]) {
    const doc = await parse(fence + 'json\r\n' + partial, live)
    assert.equal(sourceOf(doc.nodes[0]), partial)
  }
  const markdown = await parse('use **bold', true)
  assert.deepEqual(markdown.nodes[0][3], ['strong', {}, 'bold'])
  assert.deepEqual(tags(await parse('[1](https://example.org) and {name}')), ['p'])
})

test('raw documents, model component names and URL text cannot create active controls', async () => {
  const parse = createResponseParser()
  const page = '<!doctype html>\r\n<html><body>**source**</body></html>\r\n'
  const doc = await parse(page)
  assert.equal(doc.nodes[0][1].language, 'html')
  assert.equal(sourceOf(doc.nodes[0]), page)
  const prose = await parse('Example <button>press</button>.\n\n::assistant-action\n\n[local](/settings) and [docs](https://example.org)\n\n![diagram](https://example.org/diagram.png)')
  const rendered = renderToStaticMarkup(createElement(MarkdownDocument, { value: prose, transformNode: responseNode }))
  assert.match(rendered, /&lt;button&gt;press&lt;\/button&gt;/)
  assert.match(rendered, /::assistant-action/)
  assert.match(rendered, /<p>diagram<\/p>/)
  assert.doesNotMatch(rendered, /<img\b/)
  assert.doesNotMatch(rendered, /href="\/settings"/)
  assert.match(rendered, /href="https:\/\/example.org"[^>]*rel="noopener noreferrer"/)
})
