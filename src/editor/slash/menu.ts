import { slashFactory, SlashProvider } from '@milkdown/kit/plugin/slash'
import type { Editor } from '@milkdown/kit/core'
import { commandsCtx, editorViewCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import type { NodeType } from '@milkdown/kit/prose/model'
import { TextSelection, type EditorState, type Selection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { setBlockType, splitBlock, wrapIn } from '@milkdown/kit/prose/commands'
import {
  addBlockTypeCommand,
  blockquoteSchema,
  codeBlockSchema,
  headingSchema,
  insertHrCommand,
  listItemSchema,
  paragraphSchema,
  selectTextNearPosCommand,
  wrapInBlockTypeCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark'
import { createTable } from '@milkdown/kit/preset/gfm'
import { imageBlockSchema } from '@milkdown/kit/component/image-block'
import { calloutSchema } from '../callout'
import { filterItems, type SlashItem } from './items'
import { findSlashTrigger } from './trigger'

const GROUPS = [
  ['basic', '基础'],
  ['common', '常用'],
] as const

function isIn(selection: Selection, names: string[]): boolean {
  for (let depth = selection.$from.depth; depth > 0; depth--) {
    if (names.includes(selection.$from.node(depth).type.name)) return true
  }
  return false
}

function setType(ctx: Ctx, type: NodeType, attrs?: Record<string, unknown>) {
  const view = ctx.get(editorViewCtx)
  setBlockType(type, attrs)(view.state, view.dispatch, view)
  view.focus()
}

function wrap(ctx: Ctx, type: NodeType, attrs?: Record<string, unknown>) {
  const view = ctx.get(editorViewCtx)
  wrapIn(type, attrs)(view.state, view.dispatch, view)
  view.focus()
}

function call(ctx: Ctx, command: { key: unknown }, payload?: unknown) {
  ctx.get(commandsCtx).call(command.key as never, payload as never)
}

/**
 * Insert-type items place a new block at the cursor via
 * `replaceSelectionWith`, which splits the current block around it.
 * Transform-type items restyle the current block, so mid-line use first
 * splits off a fresh block for them (see run()).
 */
const INSERT_ITEMS = new Set(['hr', 'image', 'table', 'math'])

/** Every slash item keeps a working command; aliases are in items.ts. */
const RUNNERS: Record<string, (ctx: Ctx) => void> = {
  text: (ctx) => setType(ctx, paragraphSchema.type(ctx)),
  h1: (ctx) => setType(ctx, headingSchema.type(ctx), { level: 1 }),
  h2: (ctx) => setType(ctx, headingSchema.type(ctx), { level: 2 }),
  h3: (ctx) => setType(ctx, headingSchema.type(ctx), { level: 3 }),
  h4: (ctx) => setType(ctx, headingSchema.type(ctx), { level: 4 }),
  h5: (ctx) => setType(ctx, headingSchema.type(ctx), { level: 5 }),
  quote: (ctx) => wrap(ctx, blockquoteSchema.type(ctx)),
  hr: (ctx) => call(ctx, insertHrCommand),
  bullet: (ctx) => call(ctx, wrapInBulletListCommand),
  ordered: (ctx) => call(ctx, wrapInOrderedListCommand),
  task: (ctx) => call(ctx, wrapInBlockTypeCommand, {
    nodeType: listItemSchema.type(ctx),
    attrs: { checked: false },
  }),
  image: (ctx) => call(ctx, addBlockTypeCommand, { nodeType: imageBlockSchema.type(ctx) }),
  code: (ctx) => setType(ctx, codeBlockSchema.type(ctx)),
  table: (ctx) => {
    const view = ctx.get(editorViewCtx)
    const { from } = view.state.selection
    call(ctx, addBlockTypeCommand, { nodeType: createTable(ctx, 3, 3) })
    // The inserted table splits the current block at the cursor, so the
    // old `from` can land in the preceding paragraph (mid-line use).
    // Select the first cell of the table that was just inserted instead.
    let cellPos = -1
    view.state.doc.descendants((node, pos) => {
      if (cellPos >= 0 || node.type.name !== 'table' || pos < from - 2) return true
      node.descendants((child, relPos) => {
        if (cellPos >= 0) return false
        if (child.type.name === 'table_cell' || child.type.name === 'table_header') {
          cellPos = pos + 1 + relPos + 1
          return false
        }
        return true
      })
      return cellPos < 0
    })
    call(ctx, selectTextNearPosCommand, { pos: cellPos >= 0 ? cellPos : from })
  },
  math: (ctx) => call(ctx, addBlockTypeCommand, {
    nodeType: codeBlockSchema.type(ctx),
    attrs: { language: 'LaTeX' },
  }),
  callout: (ctx) => wrap(ctx, calloutSchema.type(ctx), { type: 'note' }),
}

class QuietSlashView {
  private content: HTMLElement
  private provider: SlashProvider
  private query = ''
  private active = 0
  private filtered: SlashItem[] = []
  private onKeyDown = (event: KeyboardEvent) => this.handleKey(event)
  private running = false

  constructor(private ctx: Ctx, private view: EditorView) {
    this.content = document.createElement('div')
    this.content.className = 'quiet-slash'
    this.content.dataset.show = 'false'
    this.provider = new SlashProvider({
      content: this.content,
      // Mount on body: Crepe's `.milkdown * { margin:0; padding:0 }` reset
      // would otherwise beat our padding rules and clip the panel contents.
      root: document.body,
      debounce: 20,
      offset: 8,
      shouldShow: (view) => this.shouldShow(view),
    })
    this.provider.onShow = () => { this.content.dataset.show = 'true' }
    this.provider.onHide = () => { this.content.dataset.show = 'false' }
    // Crepe's hidden default menu listens on window in capture phase; register
    // here so our handler runs first and can stop the event from reaching it.
    window.addEventListener('keydown', this.onKeyDown, true)
    this.provider.update(view)
  }

  update(view: EditorView, prevState?: EditorState) {
    this.view = view
    this.provider.update(view, prevState)
  }

  destroy() {
    window.removeEventListener('keydown', this.onKeyDown, true)
    this.provider.destroy()
    this.content.remove()
  }

  private shouldShow(view: EditorView): boolean {
    const { selection } = view.state
    if (isIn(selection, ['code_block', 'codeBlock', 'list_item', 'bullet_list', 'ordered_list', 'task_list', 'table', 'table_row', 'table_cell', 'table_header'])) return false
    if (!(selection instanceof TextSelection)) return false
    const text = this.provider.getContent(view, (node) => ['paragraph', 'heading'].includes(node.type.name))
    if (text == null) return false
    const trigger = findSlashTrigger(text)
    if (!trigger) return false
    const { $head } = selection
    // Mid-line use splits the current block, which is only well-defined at
    // the top level; nested blocks (quote/callout) keep line-start-only.
    if ($head.depth !== 1) {
      const slashOffset = $head.parentOffset - trigger.query.length - 1
      const prefix = $head.parent.textBetween(0, slashOffset, undefined, '\uFFFC')
      if (prefix.trim() !== '') return false
    }
    this.query = trigger.query
    this.active = 0
    this.filtered = filterItems(this.query)
    this.render()
    return true
  }

  private render() {
    this.content.replaceChildren()
    const scroll = document.createElement('div')
    scroll.className = 'quiet-slash-scroll'
    let index = 0
    let sections = 0
    for (const [group, title] of GROUPS) {
      const items = this.filtered.filter((item) => item.group === group)
      if (!items.length) continue
      const section = document.createElement('div')
      section.className = 'quiet-slash-group'
      const heading = document.createElement('div')
      heading.className = 'quiet-slash-title'
      heading.textContent = title
      section.appendChild(heading)

      const container = document.createElement('div')
      container.className = group === 'basic' ? 'quiet-slash-grid' : 'quiet-slash-list'
      for (const item of items) {
        const current = index++
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.index = String(current)
        button.className = group === 'basic' ? 'quiet-slash-tile' : 'quiet-slash-row'
        button.title = item.label
        if (current === this.active) button.classList.add('active')
        button.innerHTML = group === 'basic'
          ? item.icon
          : `<span class="quiet-slash-icon">${item.icon}</span><span class="quiet-slash-label">${item.label}</span>`
        button.addEventListener('mousedown', (event) => event.preventDefault())
        button.addEventListener('mouseenter', () => { this.active = current; this.updateActive() })
        button.addEventListener('click', () => this.run(current))
        container.appendChild(button)
      }
      section.appendChild(container)
      scroll.appendChild(section)
      sections++
    }
    if (!sections) {
      const empty = document.createElement('div')
      empty.className = 'quiet-slash-empty'
      empty.textContent = '没有匹配的插入项'
      scroll.appendChild(empty)
    }
    this.content.appendChild(scroll)
  }

  private updateActive() {
    this.content.querySelectorAll('.active').forEach((node) => node.classList.remove('active'))
    this.content.querySelector(`[data-index="${this.active}"]`)?.classList.add('active')
  }

  private scrollActive() {
    const active = this.content.querySelector(`[data-index="${this.active}"]`)
    active?.scrollIntoView({ block: 'nearest' })
  }

  private run(index: number) {
    const item = this.filtered[index]
    if (!item || this.running) return
    this.running = true
    try {
      this.provider.hide()
      const view = this.view
      const { selection } = view.state
      if (!(selection instanceof TextSelection) || !selection.empty) return
      const { $head } = selection
      const textBefore = $head.parent.textBetween(0, $head.parentOffset, undefined, '\uFFFC')
      const trigger = findSlashTrigger(textBefore)
      if (!trigger) return

      // Delete only the trigger range (plus separating spaces). The text
      // before the slash is never removed with it.
      const slashPos = $head.pos - trigger.query.length - 1
      const prefix = textBefore.slice(0, trigger.slashIndex)
      const prefixEmpty = prefix.trim() === ''
      let deleteFrom: number
      if (prefixEmpty) {
        deleteFrom = $head.pos - $head.parentOffset
      } else {
        if ($head.depth !== 1) return
        let end = trigger.slashIndex
        while (end > 0 && /\s/.test(textBefore[end - 1])) end--
        deleteFrom = slashPos - (trigger.slashIndex - end)
      }
      const deleteTr = view.state.tr.delete(deleteFrom, $head.pos)
      deleteTr.setSelection(TextSelection.create(deleteTr.doc, deleteFrom))
      view.dispatch(deleteTr)

      if (!prefixEmpty && !INSERT_ITEMS.has(item.id)) {
        // Transform-type items restyle the current block; give them a fresh
        // block after the preserved prefix instead of converting it.
        const $pos = view.state.doc.resolve(deleteFrom)
        if ($pos.parentOffset === $pos.parent.content.size) {
          splitBlock(view.state, view.dispatch, view)
        } else {
          const insertPos = $pos.after(1)
          const tr = view.state.tr
            .insert(insertPos, paragraphSchema.type(this.ctx).create())
          tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
          view.dispatch(tr)
        }
      }

      RUNNERS[item.id]?.(this.ctx)
      this.view.focus()
    } finally {
      this.running = false
    }
  }

  private handleKey(event: KeyboardEvent) {
    if (this.content.dataset.show !== 'true') return
    if (event.isComposing || event.keyCode === 229) return
    const size = this.filtered.length
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.provider.hide()
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && size > 0) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.active = event.key === 'ArrowDown'
        ? (this.active + 1) % size
        : (this.active - 1 + size) % size
      this.updateActive()
      this.scrollActive()
    } else if (event.key === 'Enter' && size > 0) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.run(this.active)
    }
  }
}

const [slashCtx, slashPlugin] = slashFactory('QUIET_MENU')

export const quietSlash = {
  key: slashCtx.key,
  plugins: [slashCtx, slashPlugin] as const,
  configure: (editor: Editor) => editor
    .config((ctx) => {
      ctx.set(slashCtx.key, {
        view: (view: EditorView) => new QuietSlashView(ctx, view),
      })
    })
    // The $ctx plugin must be registered: it injects QUIET_MENU_SLASH_SPEC.
    .use([slashCtx, slashPlugin]),
}
