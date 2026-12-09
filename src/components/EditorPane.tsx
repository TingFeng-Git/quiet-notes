import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  AlignLeft,
  ArrowLeft,
  Bold,
  Braces,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Code2,
  Columns2,
  Download,
  Eye,
  Focus,
  Heading1,
  Heading2,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Minus,
  MoreHorizontal,
  PanelLeftOpen,
  Pencil,
  Plus,
  Printer,
  Quote,
  Redo2,
  Save,
  Search,
  Strikethrough,
  Table2,
  Trash2,
  Type,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { Crepe, CrepeFeature } from '@milkdown/crepe'
import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/classic.css'
import { insert, replaceAll, type $Command } from '@milkdown/kit/utils'
import { commandsCtx, editorViewCtx, schemaCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { wrapIn } from '@milkdown/kit/prose/commands'
import { TextSelection, type Command } from '@milkdown/kit/prose/state'
import { redo, undo } from '@milkdown/kit/prose/history'
import { blockquoteWithoutCallouts, calloutSchema, calloutView } from '../editor/callout'
import { quietSlash } from '../editor/slash'
import {
  clearTextInCurrentBlockCommand,
  createCodeBlockCommand,
  insertHrCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark'
import { toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm'
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip'
import type { NoteRecord } from '../lib/db'
import { api } from '../lib/api'
import { fileToDataURL } from '../lib/util'
import type { FocusMode, SyncState } from '../types'

interface Props {
  note: NoteRecord | null
  bump: number
  status: SyncState
  remoteChanged: boolean
  syncing: boolean
  modes: FocusMode
  token: string
  onChange(path: string, markdown: string): void
  onSave(path: string): void
  onRename(path: string): void
  onDelete(path: string): void
  onExport(path: string): void
  onPrint(): void
  onSearch(): void
  onNewNote(): void
  onOpenFolder(path: string): void
  onToggleMode(key: keyof FocusMode): void
  onBack(): void
}

const STATUS_TEXT: Record<SyncState, string> = {
  synced: '已同步',
  dirty: '未保存',
  syncing: '同步中',
  pending: '待同步',
  conflict: '冲突',
}

/** Wrap an empty paragraph, otherwise insert a fresh callout after the current block. */
function placeCallout(ctx: Ctx) {
  const view = ctx.get(editorViewCtx)
  const schema = ctx.get(schemaCtx)
  const type = calloutSchema.type(ctx)
  const { $from } = view.state.selection
  const parent = $from.parent
  if (parent.type.name === 'paragraph' && parent.content.size === 0) {
    wrapIn(type, { type: 'note' })(view.state, view.dispatch, view)
  } else {
    const pos = $from.after($from.depth)
    const callout = type.create({ type: 'note' }, schema.nodes.paragraph.create())
    let tr = view.state.tr.insert(pos, callout)
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)))
    view.dispatch(tr.scrollIntoView())
  }
  view.focus()
}

function ToolButton({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick(): void }) {
  return (
    <button className="tool-btn" onClick={onClick} title={label} aria-label={label}>
      <Icon size={17} strokeWidth={1.7} />
    </button>
  )
}

export function EditorPane(props: Props) {
  const {
    note, bump, status, remoteChanged, syncing, modes, token,
    onChange, onSave, onRename, onDelete, onExport, onPrint, onSearch, onNewNote,
    onOpenFolder, onToggleMode, onBack,
  } = props

  const hostRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const crepeRef = useRef<Crepe | null>(null)
  const applyingRef = useRef(false)
  const syncedContentRef = useRef('')
  const lastActiveBlockRef = useRef<HTMLElement | null>(null)
  const onChangeRef = useRef(onChange)
  const modesRef = useRef(modes)
  const tokenRef = useRef(token)
  const lastScrollRef = useRef(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const [moreOpen, setMoreOpen] = useState(false)

  onChangeRef.current = onChange
  modesRef.current = modes
  tokenRef.current = token

  const path = note?.path || ''

  useEffect(() => {
    if (!path || !hostRef.current) return
    let cancelled = false
    syncedContentRef.current = note?.content || ''
    const host = hostRef.current
    // Crepe's own slash menu is mounted into a hidden detached root; our
    // pinyin-aware menu is the only visible one.
    const hiddenMenuRoot = document.createElement('div')
    hiddenMenuRoot.style.display = 'none'
    const crepe = new Crepe({
      root: host,
      defaultValue: note?.content || '',
      features: {
        [CrepeFeature.Toolbar]: false,
        [CrepeFeature.TopBar]: false,
        [CrepeFeature.AI]: false,
      },
      featureConfigs: {
        [CrepeFeature.Placeholder]: { text: '输入内容…', mode: 'block' },
        [CrepeFeature.ImageBlock]: {
          onUpload: (file: File) => fileToDataURL(file),
          blockOnUpload: (file: File) => fileToDataURL(file),
          inlineOnUpload: (file: File) => fileToDataURL(file),
          blockCaptionPlaceholderText: '添加图片说明（可选）',
          blockUploadButton: '上传图片',
          blockUploadPlaceholderText: '或粘贴图片链接',
          blockConfirmButton: '确认',
          inlineUploadButton: '上传',
          inlineUploadPlaceholderText: '或粘贴链接',
          inlineConfirmButton: '确认',
          proxyDomURL: (url: string) => {
            if (url.startsWith('.assets/')) return api.assetURL(url, tokenRef.current)
            return url
          },
        },
        [CrepeFeature.BlockEdit]: {
          slashMenu: { root: hiddenMenuRoot },
          buildMenu: (builder) => {
            let group
            try {
              group = builder.getGroup('advanced')
            } catch {
              group = builder.addGroup('advanced', '高级')
            }
            group.addItem('callout', {
              label: '高亮块',
              icon: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 8v8l9 5 9-5V8l-9-5Z"/><path d="M12 8v5M12 16h.01"/></svg>',
              onRun: (ctx) => {
                ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key)
                placeCallout(ctx)
              },
            })
          },
        },
      },
    })
    crepe.editor.use([...blockquoteWithoutCallouts, ...calloutSchema, calloutView])
    quietSlash.configure(crepe.editor)
    crepeRef.current = crepe
    applyingRef.current = true

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => {
        if (cancelled) return
        // Emissions that merely echo the content we just loaded/applied are
        // not user edits — swallowing them also lifts the applying guard
        // immediately instead of relying solely on timers.
        if (markdown === syncedContentRef.current) {
          applyingRef.current = false
          return
        }
        if (applyingRef.current) return
        // Accepted user edits become the new synced baseline, otherwise a
        // later revert to the originally loaded text would be swallowed.
        syncedContentRef.current = markdown
        onChangeRef.current(path, markdown)
      })
      listener.selectionUpdated((_ctx, selection) => {
        const current = modesRef.current
        if (!current.typewriter && !current.paragraph) return
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          if (current.paragraph) {
            const at = view.domAtPos(selection.head)
            const el = (at.node.nodeType === 1 ? at.node : at.node.parentElement) as HTMLElement | null
            const block = el?.closest('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre') as HTMLElement | null
            if (lastActiveBlockRef.current && lastActiveBlockRef.current !== block) {
              lastActiveBlockRef.current.classList.remove('qn-active-block')
            }
            lastActiveBlockRef.current = block
            if (block) block.classList.add('qn-active-block')
          }
          if (current.typewriter && Date.now() - lastScrollRef.current > 120) {
            try {
              const coords = view.coordsAtPos(selection.head)
              const scroller = scrollRef.current
              if (coords && scroller) {
                const box = scroller.getBoundingClientRect()
                const delta = coords.top - (box.top + box.height * 0.42)
                if (Math.abs(delta) > 24) {
                  lastScrollRef.current = Date.now()
                  scroller.scrollBy({ top: delta, behavior: 'smooth' })
                }
              }
            } catch {
              // Coordinates are unavailable for some selections; ignore.
            }
          }
        })
      })
    })

    let buttonObserver: MutationObserver | null = null
    const annotateTableButtons = () => {
      host.querySelectorAll<HTMLElement>('.line-handle[data-role] .add-button').forEach((button) => {
        const role = button.closest<HTMLElement>('.line-handle')?.dataset.role
        const label = role === 'x-line-drag-handle'
          ? '插入行'
          : role === 'y-line-drag-handle' ? '插入列' : ''
        if (!label || button.title === label) return
        button.title = label
        button.setAttribute('aria-label', label)
      })
    }

    void crepe.create().then(() => {
      if (cancelled) return
      annotateTableButtons()
      buttonObserver = new MutationObserver(annotateTableButtons)
      buttonObserver.observe(host, { childList: true, subtree: true })
      window.requestAnimationFrame(() => { applyingRef.current = false })
    }).catch((err) => {
      console.error('[crepe] create failed', err)
      if (!cancelled) applyingRef.current = false
    })

    return () => {
      cancelled = true
      buttonObserver?.disconnect()
      crepeRef.current = null
      hiddenMenuRoot.remove()
      void crepe.destroy().catch(() => {})
    }
    // Recreate only when switching notes; content bumps are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  useEffect(() => {
    if (!bump || !note || !crepeRef.current) return
    const crepe = crepeRef.current
    applyingRef.current = true
    syncedContentRef.current = note.content
    try {
      crepe.editor.action(replaceAll(note.content))
    } catch {
      // Editor may not be ready yet; the next note switch will pick up content.
    }
    const timer = window.setTimeout(() => { applyingRef.current = false }, 200)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bump])

  useEffect(() => {
    if (!modes.paragraph) {
      lastActiveBlockRef.current?.classList.remove('qn-active-block')
      lastActiveBlockRef.current = null
    }
  }, [modes.paragraph, path])

  function run<T>(cmd: $Command<T>, payload?: T) {
    const crepe = crepeRef.current
    if (!crepe) return
    try {
      crepe.editor.action((ctx) => {
        ctx.get(commandsCtx).call(cmd.key, payload)
        ctx.get(editorViewCtx).focus()
      })
    } catch {
      // Ignore commands that are not applicable to the current selection.
    }
  }

  function runHistory(cmd: Command) {
    const crepe = crepeRef.current
    if (!crepe) return
    try {
      crepe.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        cmd(view.state, view.dispatch, view)
        view.focus()
      })
    } catch {
      // Ignore.
    }
  }

  function insertCallout() {
    const crepe = crepeRef.current
    if (!crepe) return
    try {
      crepe.editor.action(placeCallout)
    } catch {
      // Ignore if the current selection cannot accept a callout.
    }
  }

  function runInsert(markdown: string) {
    const crepe = crepeRef.current
    if (!crepe) return
    try {
      crepe.editor.action((ctx) => ctx.get(editorViewCtx).focus())
      crepe.editor.action(insert(markdown))
    } catch {
      // Ignore.
    }
  }

  async function onImagePicked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const data = await fileToDataURL(file)
      runInsert(`\n![${file.name}](${data})\n`)
    } catch {
      // The image feature's own error path also handles this.
    }
  }

  const segments = path ? path.split('/') : []
  const title = segments.length ? segments[segments.length - 1].replace(/\.md$/i, '') : ''
  // The note body may already start with an H1 of the same title; don't print it twice.
  const hideDisplayTitle = !!note && !!title && note.content.trimStart().startsWith(`# ${title}`)

  return (
    <section className={`editor-pane ${modes.focus ? 'focus-mode' : ''} ${modes.paragraph ? 'paragraph-focus' : ''}`} aria-label="编辑器">
      <header className="editor-head">
        <div className="editor-head-left">
          {modes.focus && (
            <button className="icon-btn editor-expand-btn" onClick={() => onToggleMode('focus')} title="展开侧栏" aria-label="展开侧栏">
              <PanelLeftOpen size={19} />
            </button>
          )}
          <button className="icon-btn mobile-back" onClick={onBack} title="返回列表" aria-label="返回列表">
            <ArrowLeft size={19} />
          </button>
          <div className="breadcrumbs">
            {segments.slice(0, -1).map((seg, i) => (
              <span key={`${seg}-${i}`}>
                <button onClick={() => onOpenFolder(segments.slice(0, i + 1).join('/'))}>{seg}</button>
                <ChevronRight size={13} />
              </span>
            ))}
            <span className="crumb-current">{title}</span>
          </div>
        </div>
        <div className="editor-head-right">
          <span className={`status ${status}`} title={STATUS_TEXT[status]}>
            {status === 'syncing' ? <Loader2 size={13} className="spin" />
              : status === 'pending' ? <CloudOff size={13} />
                : status === 'synced' ? <Cloud size={13} />
                  : status === 'conflict' ? <Columns2 size={13} />
                    : <span className="status-dot" />}
            {STATUS_TEXT[status]}
          </span>
          <button className="btn save-btn" onClick={() => onSave(path)} disabled={syncing} title="保存并同步 (⌘S)">
            {syncing ? <Loader2 size={15} className="spin" /> : status === 'synced' ? <Check size={15} /> : <Save size={15} />}
            <span>保存</span>
          </button>
          <button className="icon-btn editor-new-btn" onClick={onNewNote} title="新建笔记" aria-label="新建笔记"><Plus size={19} /></button>
          <button className="icon-btn" onClick={onSearch} title="搜索 (⌘K)" aria-label="搜索"><Search size={18} /></button>
          <button className="icon-btn editor-delete-btn" onClick={() => onDelete(path)} title="移到回收站" aria-label="移到回收站"><Trash2 size={18} /></button>
          <div className="more-wrap">
            <button className={`icon-btn ${moreOpen ? 'active' : ''}`} onClick={() => setMoreOpen((v) => !v)} title="更多" aria-label="更多">
              <MoreHorizontal size={19} />
            </button>
            {moreOpen && (
              <>
                <div className="menu-backdrop" onClick={() => setMoreOpen(false)} />
                <div className="more-menu">
                  <button onClick={() => { onToggleMode('focus'); setMoreOpen(false) }} className={modes.focus ? 'checked' : ''}>
                    <Focus size={16} /> 专注模式 {modes.focus && <Check size={14} />}
                  </button>
                  <button onClick={() => { onToggleMode('typewriter'); setMoreOpen(false) }} className={modes.typewriter ? 'checked' : ''}>
                    <AlignLeft size={16} /> 打字机模式 {modes.typewriter && <Check size={14} />}
                  </button>
                  <button onClick={() => { onToggleMode('paragraph'); setMoreOpen(false) }} className={modes.paragraph ? 'checked' : ''}>
                    <Type size={16} /> 段落聚焦 {modes.paragraph && <Check size={14} />}
                  </button>
                  <div className="menu-divider" />
                  <button onClick={() => { onExport(path); setMoreOpen(false) }}><Download size={16} /> 导出 Markdown</button>
                  <button onClick={() => { onPrint(); setMoreOpen(false) }}><Printer size={16} /> 打印 / 存为 PDF</button>
                  <div className="menu-divider" />
                  <button onClick={() => { onRename(path); setMoreOpen(false) }}><Pencil size={16} /> 重命名</button>
                  <button className="danger" onClick={() => { onDelete(path); setMoreOpen(false) }}><Trash2 size={16} /> 移到回收站</button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {remoteChanged && (
        <div className="remote-banner">
          其他设备更新了这篇笔记。本地修改仍被保留，保存时可能出现冲突。
        </div>
      )}

      <div className="format-bar" role="toolbar" aria-label="格式工具栏">
        <ToolButton icon={Heading1} label="一级标题" onClick={() => run(wrapInHeadingCommand, 1)} />
        <ToolButton icon={Heading2} label="二级标题" onClick={() => run(wrapInHeadingCommand, 2)} />
        <span className="tool-sep" />
        <ToolButton icon={Bold} label="加粗" onClick={() => run(toggleStrongCommand)} />
        <ToolButton icon={Italic} label="斜体" onClick={() => run(toggleEmphasisCommand)} />
        <ToolButton icon={Strikethrough} label="删除线" onClick={() => run(toggleStrikethroughCommand)} />
        <ToolButton icon={Code2} label="行内代码" onClick={() => run(toggleInlineCodeCommand)} />
        <span className="tool-sep" />
        <ToolButton icon={Quote} label="引用" onClick={() => run(wrapInBlockquoteCommand)} />
        <ToolButton icon={Highlighter} label="高亮块" onClick={insertCallout} />
        <ToolButton icon={List} label="无序列表" onClick={() => run(wrapInBulletListCommand)} />
        <ToolButton icon={ListOrdered} label="有序列表" onClick={() => run(wrapInOrderedListCommand)} />
        <ToolButton icon={Link2} label="链接" onClick={() => run(toggleLinkCommand)} />
        <span className="tool-sep" />
        <ToolButton icon={Table2} label="表格" onClick={() => runInsert('\n| 列 1 | 列 2 |\n| --- | --- |\n|  |  |\n')} />
        <ToolButton icon={Braces} label="代码块" onClick={() => run(createCodeBlockCommand)} />
        <ToolButton icon={Eye} label="公式块" onClick={() => runInsert('\n$$\n\n$$\n')} />
        <ToolButton icon={Minus} label="分隔线" onClick={() => run(insertHrCommand)} />
        <ToolButton icon={ImagePlus} label="插入图片" onClick={() => fileRef.current?.click()} />
        <span className="tool-sep" />
        <ToolButton icon={Undo2} label="撤销" onClick={() => runHistory(undo)} />
        <ToolButton icon={Redo2} label="重做" onClick={() => runHistory(redo)} />
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={onImagePicked} />
      </div>

      <div className={`editor-scroll ${modes.typewriter ? 'typewriter' : ''}`} ref={scrollRef}>
        <div className="paper-sheet">
          {!hideDisplayTitle && <div className="note-title-display">{title}</div>}
          <div ref={hostRef} className="milkdown-host" />
          <div className="sheet-foot">用 <kbd>/</kbd> 唤出菜单 · 内容仅保存在本地，直到你点击保存</div>
        </div>
      </div>
    </section>
  )
}
