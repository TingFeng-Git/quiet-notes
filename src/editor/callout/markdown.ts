import type { MarkdownNode } from '@milkdown/transformer'

export type CalloutType = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export const CALLOUT_TYPES: CalloutType[] = ['note', 'tip', 'important', 'warning', 'caution']

// The `\\?` also accepts markers from older saves that were escaped as `\[!NOTE]`.
const MARKER = /^\s*\\?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)/i

/** Pure helper shared by the node schema and its tests. */
export function parseCalloutMarker(text: string): CalloutType | null {
  const match = MARKER.exec(text || '')
  return match ? (match[1].toLowerCase() as CalloutType) : null
}

export function calloutMarker(type: CalloutType): string {
  return `[!${type.toUpperCase()}]`
}

export function stripCalloutMarker(text: string): string {
  return (text || '').replace(MARKER, '').trimStart()
}

/** Only a blockquote whose first paragraph starts with a known marker is a callout. */
export function calloutTypeFromBlockquote(node: MarkdownNode): CalloutType | null {
  if (node.type !== 'blockquote') return null
  const first = node.children?.[0]
  if (!first || first.type !== 'paragraph') return null
  const text = first.children?.find((child) => child.type === 'text')
  if (!text || typeof text.value !== 'string') return null
  return parseCalloutMarker(text.value)
}

function textValue(node: MarkdownNode): string {
  return typeof node.value === 'string' ? node.value : ''
}

/** Empty paragraphs, hard breaks and HTML-entity-only lines left by old saves. */
function isBlankNode(node: MarkdownNode): boolean {
  if (node.type === 'break') return true
  if (node.type === 'text' || node.type === 'html') return textValue(node).trim() === ''
  if (node.type !== 'paragraph') return false
  const children = node.children || []
  if (children.length === 0) return true
  return children.every((child) => child.type === 'break'
    || ((child.type === 'text' || child.type === 'html') && textValue(child).trim() === ''))
}

/** Remove the marker line, blank/break nodes after it, and legacy entity newlines. */
export function calloutChildren(node: MarkdownNode): MarkdownNode[] {
  const children = [...(node.children || [])]
  const first = children[0]

  if (first?.type === 'paragraph') {
    const inner = [...(first.children || [])]
    const index = inner.findIndex((child) => child.type === 'text')
    if (index >= 0) {
      const text = inner[index]
      const value = textValue(text)
      if (parseCalloutMarker(value) !== null) {
        const rest = stripCalloutMarker(value).replace(/^\s+/, '')
        const next = [
          ...inner.slice(0, index),
          ...(rest ? [{ ...text, value: rest }] : []),
          ...inner.slice(index + 1),
        ]
        while (next.length && next[0].type === 'break') next.shift()
        const onlyBlank = next.every((child) => child.type === 'break'
          || ((child.type === 'text' || child.type === 'html') && textValue(child).trim() === ''))
        if (onlyBlank) children.shift()
        else children[0] = { ...first, children: next }
      }
    }
  }

  while (children.length && isBlankNode(children[0])) children.shift()

  // `content: 'block+'` needs one valid child even for an empty callout.
  if (children.length === 0) return [{ type: 'paragraph', children: [] }]

  // A separate marker paragraph may be followed by `&#xA;` (decoded to \n).
  const leading = children[0]
  if (leading?.type === 'paragraph') {
    const inner = [...(leading.children || [])]
    while (inner.length && inner[0].type === 'break') inner.shift()
    const text = inner[0]
    if (text?.type === 'text' && typeof text.value === 'string') {
      const trimmed = text.value.replace(/^\s+/, '')
      inner[0] = trimmed ? { ...text, value: trimmed } : text
      children[0] = { ...leading, children: inner }
    }
  }
  return children
}

/** Raw mdast value: remark writes `html` nodes verbatim, unlike `text` nodes. */
export function calloutMarkdownValue(type: CalloutType, contentMarkdown: string): string {
  const content = contentMarkdown.trim()
  return content ? `${calloutMarker(type)}\n${content}` : calloutMarker(type)
}

export function calloutBlockquoteNode(type: CalloutType, contentMarkdown: string): MarkdownNode {
  return {
    type: 'blockquote',
    children: [{ type: 'html', value: calloutMarkdownValue(type, contentMarkdown) }],
  }
}
