import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import type { MarkdownNode } from '@milkdown/transformer'
import { excerpt } from '../../lib/util'
import {
  CALLOUT_TYPES,
  calloutBlockquoteNode,
  calloutChildren,
  calloutMarker,
  calloutTypeFromBlockquote,
  parseCalloutMarker,
  stripCalloutMarker,
  type CalloutType,
} from './markdown'

function stringify(node: MarkdownNode): string {
  return unified().use(remarkStringify)
    .stringify({ type: 'root', children: [node] } as never)
    .trimEnd()
}

function parse(markdown: string): MarkdownNode {
  return unified().use(remarkParse).parse(markdown) as unknown as MarkdownNode
}

function quote(firstLine: string, extra: MarkdownNode[] = []): MarkdownNode {
  return {
    type: 'blockquote',
    children: [
      { type: 'paragraph', children: [{ type: 'text', value: firstLine }] },
      ...extra,
    ],
  }
}

describe('GitHub Alerts marker parsing', () => {
  it('maps all five [!TYPE] markers to their callout type', () => {
    const expected: Record<CalloutType, CalloutType> = {
      note: 'note',
      tip: 'tip',
      important: 'important',
      warning: 'warning',
      caution: 'caution',
    }
    for (const type of CALLOUT_TYPES) {
      expect(parseCalloutMarker(`[!${type.toUpperCase()}]`)).toBe(expected[type])
      expect(calloutTypeFromBlockquote(quote(`[!${type.toUpperCase()}]`))).toBe(type)
    }
  })

  it('does not treat a plain quote as a callout', () => {
    expect(calloutTypeFromBlockquote(quote('这是一段普通引用'))).toBeNull()
    expect(parseCalloutMarker('> 引用')).toBeNull()
  })

  it('leaves unknown markers as a normal quote', () => {
    expect(parseCalloutMarker('[!FOO]')).toBeNull()
    expect(calloutTypeFromBlockquote(quote('[!FOO]'))).toBeNull()
  })

  it('strips only the marker line and keeps the rest', () => {
    const node = quote('[!WARNING]', [
      { type: 'paragraph', children: [{ type: 'text', value: '删除前请先导出备份。' }] },
    ])
    expect(calloutTypeFromBlockquote(node)).toBe('warning')
    expect(calloutChildren(node)).toEqual([
      { type: 'paragraph', children: [{ type: 'text', value: '删除前请先导出备份。' }] },
    ])
    expect(stripCalloutMarker('[!WARNING] 注意')).toBe('注意')
  })

  it('round-trips every type through marker -> serialize -> parse', () => {
    for (const type of CALLOUT_TYPES) {
      const markdown = `> ${calloutMarker(type)}\n> 内容\n`
      const firstLine = markdown.split('\n')[0].replace(/^>\s*/, '')
      expect(parseCalloutMarker(firstLine)).toBe(type)
      expect(parseCalloutMarker(calloutMarker(parseCalloutMarker(firstLine)!))).toBe(type)
    }
  })
})

describe('callout markdown output', () => {
  it('writes an unescaped marker and body on adjacent quote lines', () => {
    for (const type of CALLOUT_TYPES) {
      const markdown = stringify(calloutBlockquoteNode(type, '正文'))
      expect(markdown).toBe(`> [!${type.toUpperCase()}]\n> 正文`)
      expect(markdown).not.toContain('\\![')
    }
  })

  it('round-trips serialized markdown without &#xA; or blank quote lines', () => {
    for (const type of CALLOUT_TYPES) {
      const markdown = stringify(calloutBlockquoteNode(type, '正文'))
      const blockquote = (parse(markdown).children as MarkdownNode[])[0]
      expect(calloutTypeFromBlockquote(blockquote)).toBe(type)
      const children = calloutChildren(blockquote)
      expect(children).toHaveLength(1)
      expect(JSON.stringify(children)).not.toContain('&#xA;')
      expect(JSON.stringify(children)).toContain('正文')
    }
  })

  it('cleans legacy escaped markers and entity newlines on parse', () => {
    const blockquote = (parse('> \\[!NOTE]\n>\n> &#xA;这是正文').children as MarkdownNode[])[0]
    expect(calloutTypeFromBlockquote(blockquote)).toBe('note')
    const children = calloutChildren(blockquote)
    expect(children).toHaveLength(1)
    expect(JSON.stringify(children)).toContain('这是正文')
    expect(JSON.stringify(children)).not.toContain('&#xA;')
  })

  it('keeps marker lines and HTML entities out of note previews', () => {
    const preview = excerpt('> [!WARNING]\n>\n> &#xA;这是提示，&nbsp;包含 **加粗**。')
    expect(preview).toContain('这是提示')
    expect(preview).not.toContain('[!WARNING]')
    expect(preview).not.toContain('&#xA;')
    expect(preview).not.toContain('&nbsp;')
  })

  it('writes an empty callout as a marker-only quote line', () => {
    for (const type of CALLOUT_TYPES) {
      const markdown = stringify(calloutBlockquoteNode(type, ''))
      expect(markdown).toBe(`> [!${type.toUpperCase()}]`)
      expect(markdown).not.toContain('<br')
    }
  })

  it('parses a marker-only callout into one empty paragraph', () => {
    for (const type of CALLOUT_TYPES) {
      const markdown = `> [!${type.toUpperCase()}]`
      const blockquote = (parse(markdown).children as MarkdownNode[])[0]
      expect(calloutTypeFromBlockquote(blockquote)).toBe(type)
      const children = calloutChildren(blockquote)
      expect(children).toHaveLength(1)
      expect(children[0].type).toBe('paragraph')
      expect(JSON.stringify(children)).not.toContain('<br')
      expect(JSON.stringify(children)).not.toContain('&#xA;')
    }
  })

  it('strips <br /> and HTML tags from previews', () => {
    const preview = excerpt('> [!NOTE]\n> <br /> &#xA;正文 <em>强调</em>')
    expect(preview).toContain('正文')
    expect(preview).not.toContain('<br')
    expect(preview).not.toContain('&#xA;')
    expect(preview).not.toContain('[!NOTE]')
  })
})
