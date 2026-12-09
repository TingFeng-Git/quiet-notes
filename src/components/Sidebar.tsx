import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  Download,
  FileText,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  Minus,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { buildTree, type TreeNode } from '@shared/paths'
import { EDITOR_FONT_DEFAULT, EDITOR_FONT_MAX, EDITOR_FONT_MIN } from '../lib/editorFontSize'
import type { Entry } from '@shared/types'
import type { ThemeName, ThemeMode } from '../types'

interface Props {
  entries: Entry[]
  folder: string
  selectedPath: string | null
  trashOpen: boolean
  theme: ThemeName
  mode: ThemeMode
  dirtyCount: number
  pendingCount: number
  onSelectFolder(path: string): void
  onSelectNote(path: string): void
  onDeleteNote(path: string): void
  onDeleteFolder(path: string): void
  onCreate(kind: 'note' | 'folder'): void
  onSearch(): void
  onTrash(): void
  onExportAll(): void
  onTheme(theme: ThemeName): void
  onMode(mode: ThemeMode): void
  onClose(): void
  /** Desktop only: collapse both side columns (same state as focus mode). */
  onToggleFocus(): void
  editorFontSize: number
  onEditorFontSize(size: number): void
}

/** A folder is only visible when every ancestor is expanded. */
function withAncestors(path: string): string[] {
  if (!path) return ['']
  const parts = path.split('/')
  return ['', ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))]
}

const THEMES: { key: ThemeName; label: string }[] = [
  { key: 'paper', label: '纸感' },
  { key: 'calm', label: '静谧' },
  { key: 'sun', label: '暖阳' },
  { key: 'night', label: '夜读' },
]

function FolderBranch({
  node,
  depth,
  folder,
  selectedPath,
  expanded,
  toggle,
  onSelectFolder,
  onSelectNote,
  onDeleteNote,
  onDeleteFolder,
}: {
  node: TreeNode
  depth: number
  folder: string
  selectedPath: string | null
  expanded: Set<string>
  toggle(path: string): void
  onSelectFolder(path: string): void
  onSelectNote(path: string): void
  onDeleteNote(path: string): void
  onDeleteFolder(path: string): void
}) {
  const open = expanded.has(node.path)
  const hasChildren = node.children.length > 0 || node.notes.length > 0
  const isVirtual = node.path === ''
  return (
    <div className="tree-branch">
      <div className={`tree-row ${folder === node.path && !selectedPath ? 'active' : ''} ${isVirtual ? 'virtual' : ''}`}>
        {hasChildren ? (
          <button
            type="button"
            className="tree-caret-btn"
            style={{ marginLeft: depth * 14 }}
            aria-expanded={open}
            aria-label={`${open ? '收起' : '展开'}${node.name}`}
            onClick={(e) => { e.stopPropagation(); toggle(node.path) }}
          >
            <ChevronRight size={13} className={open ? 'rotated' : ''} />
          </button>
        ) : (
          <span className="tree-caret-spacer" style={{ marginLeft: depth * 14 }} />
        )}
        <button
          className={`tree-row-main ${isVirtual ? 'no-delete' : ''}`}
          onClick={() => onSelectFolder(node.path)}
          title={node.path || '全部笔记'}
        >
          {isVirtual
            ? <Files size={16} strokeWidth={1.6} />
            : open ? <FolderOpen size={16} strokeWidth={1.6} /> : <Folder size={16} strokeWidth={1.6} />}
          <span className="tree-name">{node.name}</span>
          {!isVirtual && <span className="tree-count">{node.notes.length + node.children.length}</span>}
        </button>
        {!isVirtual && (
          <button
            className="tree-delete"
            title="移到回收站"
            aria-label="移到回收站"
            onClick={(e) => { e.stopPropagation(); onDeleteFolder(node.path) }}
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {open && (
        <div>
          {node.children.map((child) => (
            <FolderBranch
              key={child.path}
              node={child}
              depth={depth + 1}
              folder={folder}
              selectedPath={selectedPath}
              expanded={expanded}
              toggle={toggle}
              onSelectFolder={onSelectFolder}
              onSelectNote={onSelectNote}
              onDeleteNote={onDeleteNote}
              onDeleteFolder={onDeleteFolder}
            />
          ))}
          {node.notes.map((note) => (
            <div
              key={note.path}
              className={`tree-row note ${selectedPath === note.path ? 'active' : ''}`}
              style={{ paddingLeft: 26 + depth * 14 }}
            >
              <button
                className="tree-row-main"
                onClick={() => onSelectNote(note.path)}
                title={note.path}
              >
                <FileText size={15} strokeWidth={1.6} />
                <span className="tree-name">{note.path.split('/').pop()?.replace(/\.md$/i, '')}</span>
              </button>
              <button
                className="tree-delete"
                title="移到回收站"
                aria-label="移到回收站"
                onClick={(e) => { e.stopPropagation(); onDeleteNote(note.path) }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function Sidebar(props: Props) {
  const {
    entries, folder, selectedPath, trashOpen, theme, mode, dirtyCount, pendingCount,
    onSelectFolder, onSelectNote, onDeleteNote, onDeleteFolder, onCreate, onSearch, onTrash, onExportAll, onTheme, onMode, onClose, onToggleFocus, editorFontSize, onEditorFontSize,
  } = props
  const tree = useMemo(() => buildTree(entries), [entries])
  const virtualRoot = tree.find((node) => node.path === '')
  const folders = tree.filter((node) => node.path !== '')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(withAncestors(folder)))

  useEffect(() => {
    // Auto-expand once when navigating to a folder; later collapses stick.
    setExpanded((prev) => new Set([...prev, ...withAncestors(folder)]))
  }, [folder])

  function toggle(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <button className="brand" onClick={() => onSelectFolder('')} title="回到全部笔记">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>
          <span>quiet<span className="brand-dot">.</span></span>
        </button>
        <button className="icon-btn sidebar-collapse" onClick={onToggleFocus} title="折叠侧栏" aria-label="折叠侧栏">
          <PanelLeftClose size={19} />
        </button>
        <button className="icon-btn sidebar-close" onClick={onClose} title="收起侧栏" aria-label="收起侧栏">
          <X size={19} />
        </button>
      </div>

      <div className="sidebar-actions">
        <button className="sidebar-action primary" onClick={() => onCreate('note')}>
          <Plus size={17} strokeWidth={1.8} /> 新建笔记
        </button>
        <button className="sidebar-action secondary" onClick={() => onCreate('folder')}>
          <FolderPlus size={16} strokeWidth={1.7} /> 新建文件夹
        </button>
        <button className="sidebar-action" onClick={onSearch} title="搜索 (⌘K)">
          <Search size={16} strokeWidth={1.7} /> 搜索
        </button>
      </div>

      {virtualRoot && (
        <nav className="tree root-tree" aria-label="根目录笔记">
          <FolderBranch
            node={virtualRoot}
            depth={0}
            folder={folder}
            selectedPath={selectedPath}
            expanded={expanded}
            toggle={toggle}
            onSelectFolder={onSelectFolder}
            onSelectNote={onSelectNote}
            onDeleteNote={onDeleteNote}
            onDeleteFolder={onDeleteFolder}
          />
        </nav>
      )}

      <div className="sidebar-section-label">文件夹</div>
      <nav className="tree" aria-label="文件夹树">
        {folders.length === 0 && <p className="tree-empty">还没有文件夹</p>}
        {folders.map((node) => (
          <FolderBranch
            key={node.path}
            node={node}
            depth={0}
            folder={folder}
            selectedPath={selectedPath}
            expanded={expanded}
            toggle={toggle}
            onSelectFolder={onSelectFolder}
            onSelectNote={onSelectNote}
            onDeleteNote={onDeleteNote}
            onDeleteFolder={onDeleteFolder}
          />
        ))}
      </nav>

      <div className="sidebar-bottom">
        {(dirtyCount > 0 || pendingCount > 0) && (
          <div className="sync-hint">
            <span className={`sync-dot ${pendingCount > 0 ? 'pending' : 'dirty'}`} />
            {pendingCount > 0 ? `${pendingCount} 篇待联网同步` : `${dirtyCount} 篇未保存`}
          </div>
        )}
        <button className={`sidebar-link ${trashOpen ? 'active' : ''}`} onClick={onTrash}>
          <Trash2 size={16} strokeWidth={1.7} /> 回收站
        </button>
        <button className="sidebar-link" onClick={onExportAll}>
          <Download size={16} strokeWidth={1.7} /> 导出全部
        </button>
        <div className="theme-row">
          <div className="theme-swatches">
            {THEMES.map((t) => (
              <button
                key={t.key}
                className={`theme-swatch ${t.key} ${theme === t.key ? 'selected' : ''}`}
                onClick={() => onTheme(t.key)}
                title={t.label}
                aria-label={`${t.label}主题`}
              />
            ))}
          </div>
          <button
            className="icon-btn"
            onClick={() => onMode(mode === 'dark' ? 'light' : 'dark')}
            title={mode === 'dark' ? '切换浅色' : '切换深色'}
            aria-label="切换明暗"
          >
            {mode === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
        <div className="font-size-row">
          <span className="font-size-label">正文字号</span>
          <div className="font-size-stepper">
            <button
              className="icon-btn font-size-btn"
              disabled={editorFontSize <= EDITOR_FONT_MIN}
              onClick={() => onEditorFontSize(editorFontSize - 1)}
              title="减小字号"
              aria-label="减小字号"
            >
              <Minus size={14} />
            </button>
            <button
              className="font-size-value"
              onClick={() => onEditorFontSize(EDITOR_FONT_DEFAULT)}
              title="重置字号"
              aria-label="重置字号"
            >
              {editorFontSize}px
            </button>
            <button
              className="icon-btn font-size-btn"
              disabled={editorFontSize >= EDITOR_FONT_MAX}
              onClick={() => onEditorFontSize(editorFontSize + 1)}
              title="增大字号"
              aria-label="增大字号"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      </div>
    </aside>
  )
}
