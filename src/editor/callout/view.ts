import { $view } from '@milkdown/kit/utils'
import type { Node } from '@milkdown/kit/prose/model'
import type { EditorView, NodeView } from '@milkdown/kit/prose/view'
import { CALLOUT_TYPES, type CalloutType } from './markdown'
import { calloutSchema } from './schema'

const ICON_PATHS: Record<CalloutType, string> = {
  note: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  tip: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5V16h8v-2.5A6 6 0 0 0 12 3Z"/>',
  important: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/><path d="M12 6h.01"/>',
  warning: '<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 10v4M12 17h.01"/>',
  caution: '<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8l5-5Z"/><path d="M12 8v5M12 16h.01"/>',
}

function iconSVG(type: CalloutType): string {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[type]}</svg>`
}

const LABELS: Record<CalloutType, string> = {
  note: '笔记',
  tip: '提示',
  important: '重要',
  warning: '警告',
  caution: '注意',
}

export const calloutView = $view(calloutSchema.node, () => {
  return (originalNode: Node, view: EditorView, getPos: () => number | undefined): NodeView => {
  let current = originalNode
  let type = (current.attrs.type as CalloutType) || 'note'

  const dom = document.createElement('div')
  const icon = document.createElement('span')
  const contentDOM = document.createElement('div')
  const controls = document.createElement('div')

  function applyType(next: CalloutType) {
    type = next
    dom.className = `callout callout-${next}`
    icon.innerHTML = iconSVG(next)
  }

  function dispatchType(next: CalloutType) {
    const pos = getPos()
    if (pos === undefined) return
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, type: next }))
    view.focus()
  }

  function removeNode() {
    const pos = getPos()
    if (pos === undefined) return
    view.dispatch(view.state.tr.delete(pos, pos + current.nodeSize))
    view.focus()
  }

  icon.className = 'callout-icon'
  icon.contentEditable = 'false'
  contentDOM.className = 'callout-content'
  controls.className = 'callout-controls'
  controls.contentEditable = 'false'
  controls.addEventListener('mousedown', (event) => event.preventDefault())

  for (const candidate of CALLOUT_TYPES) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `callout-dot callout-dot-${candidate}`
    button.title = LABELS[candidate]
    button.setAttribute('aria-label', LABELS[candidate])
    button.tabIndex = -1
    button.addEventListener('click', () => dispatchType(candidate))
    controls.appendChild(button)
  }

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'callout-remove'
  remove.title = '删除高亮块'
  remove.setAttribute('aria-label', '删除高亮块')
  remove.tabIndex = -1
  remove.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'
  remove.addEventListener('click', removeNode)
  controls.appendChild(remove)

  applyType(type)
  dom.append(icon, contentDOM, controls)

  return {
    dom,
    contentDOM,
    update(updated) {
      if (updated.type !== current.type) return false
      current = updated
      const next = (updated.attrs.type as CalloutType) || 'note'
      if (next !== type) applyType(next)
      return true
    },
    stopEvent(event) {
      const target = event.target as globalThis.Node | null
      return !!target && (controls.contains(target) || icon.contains(target))
    },
    ignoreMutation(mutation) {
      const target = mutation.target as globalThis.Node | null
      return !!target && (controls.contains(target) || icon.contains(target))
    },
  }
  }
})
