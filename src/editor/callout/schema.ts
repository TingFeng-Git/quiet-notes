import { $nodeSchema } from '@milkdown/kit/utils'
import { remarkCtx } from '@milkdown/kit/core'
import { SerializerState } from '@milkdown/transformer'
import { blockquoteSchema } from '@milkdown/kit/preset/commonmark'
import {
  CALLOUT_TYPES,
  calloutChildren,
  calloutMarkdownValue,
  calloutTypeFromBlockquote,
  type CalloutType,
} from './markdown'

function isCalloutType(value: unknown): value is CalloutType {
  return typeof value === 'string' && CALLOUT_TYPES.includes(value as CalloutType)
}

/** GitHub Alerts blockquote -> defining callout node, portable markdown both ways. */
export const calloutSchema = $nodeSchema('callout', (ctx) => ({
  attrs: { type: { default: 'note' } },
  content: 'block+',
  group: 'block',
  defining: true,
  parseDOM: [
    {
      tag: 'div[data-callout]',
      getAttrs: (dom) => {
        const value = (dom as HTMLElement).getAttribute('data-callout')
        return isCalloutType(value) ? { type: value } : false
      },
    },
  ],
  toDOM: (node) => [
    'div',
    { 'data-callout': node.attrs.type, class: `callout callout-${node.attrs.type}` },
    0,
  ],
  parseMarkdown: {
    match: (node) => calloutTypeFromBlockquote(node) !== null,
    runner: (state, node, type) => {
      const calloutType = calloutTypeFromBlockquote(node)
      if (!calloutType) return
      state.openNode(type, { type: calloutType })
      state.next(calloutChildren(node))
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'callout' && isCalloutType(node.attrs.type),
    runner: (state, node) => {
      const type = node.attrs.type as CalloutType
      // Serialize children to markdown first, then emit the marker + content as
      // one raw mdast `html` node so remark cannot escape `[!NOTE]` into
      // `\[!NOTE]` or insert a blank `>` line between marker and body.
      const emptyBody = node.childCount === 1
        && node.firstChild?.type.name === 'paragraph'
        && node.firstChild.content.size === 0
      let content = ''
      if (!emptyBody) {
        const remark = ctx.get(remarkCtx)
        const childState = new SerializerState(state.schema)
        // SerializerState.build() pops a root element; serializing a bare
        // Fragment without opening one throws "Stack over flow" on create.
        childState.openNode('root')
        childState.next(node.content)
        content = remark.stringify(childState.build() as never).trim()
        // An empty paragraph may be preserved as `<br />`; don't write it.
        if (content.replace(/<br\s*\/?>/gi, '').trim() === '') content = ''
      }
      state.openNode('blockquote')
      state.addNode('html', undefined, calloutMarkdownValue(type, content))
      state.closeNode()
    },
  },
}))

/**
 * Parsers pick the first schema node whose `parseMarkdown.match` accepts the
 * mdast node, so a plain blockquote would otherwise swallow every alert.
 */
export const blockquoteWithoutCallouts = blockquoteSchema.extendSchema((prev) => (ctx) => {
  const schema = prev(ctx)
  return {
    ...schema,
    parseMarkdown: {
      ...schema.parseMarkdown,
      match: (node) => schema.parseMarkdown.match(node) && calloutTypeFromBlockquote(node) === null,
    },
  }
})
