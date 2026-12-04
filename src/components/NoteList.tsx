import { useMemo } from 'react'
import { ArrowLeft, ChevronRight, FileText, Folder, FolderPlus, Plus, SortAsc, SortDesc, Trash2 } from 'lucide-react'
import { parentPath, titleFromPath } from '@shared/paths'
import type { Entry } from '@shared/types'
import type { NoteRecord } from '../lib/db'
import { excerpt, formatTime } from '../lib/util'

interface Props {
  entries: Entry[]
  notes: NoteRecord[]
  folder: string
  selectedPath: string | null
  sort: 'name' | 'mtime'
  loading: boolean
  onSort(sort: 'name' | 'mtime'): void
  onOpenNote(path: string): void
  onOpenFolder(path: string): void
  onDeleteFolder(path: string): void
  onCreateNote(): void
  onCreateFolder(): void
  onBack(): void
}

interface Item {
  path: string
  kind: 'note' | 'folder'
  title: string
  mtime: number
  summary: string
  dirty: boolean
  pending: boolean
  count: number
}

function EmptyState({ onCreateNote, onCreateFolder }: { onCreateNote(): void; onCreateFolder(): void }) {
  return (
    <div className="empty-state">
      <svg viewBox="0 0 180 140" className="empty-art" aria-hidden="true">
        <ellipse cx="90" cy="120" rx="58" ry="8" fill="currentColor" opacity=".07" />
        <rect x="48" y="26" width="76" height="92" rx="8" fill="currentColor" opacity=".07" transform="rotate(-9 86 72)" />
        <rect x="54" y="24" width="76" height="92" rx="8" fill="currentColor" opacity=".11" transform="rotate(4 92 70)" />
        <rect x="58" y="22" width="76" height="92" rx="8" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" opacity=".85" />
        <line x1="72" y1="48" x2="118" y2="48" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" opacity=".5" />
        <line x1="72" y1="62" x2="120" y2="62" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".35" />
        <line x1="72" y1="76" x2="106" y2="76" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".35" />
        <circle cx="132" cy="36" r="13" fill="var(--accent-soft)" />
        <path d="M132 30v12M126 36h12" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <h3>这里还很安静</h3>
      <p>写下第一篇笔记，让想法有个落脚的地方。</p>
      <div className="empty-actions">
        <button className="btn primary" onClick={onCreateNote}><Plus size={16} /> 新建笔记</button>
        <button className="btn ghost" onClick={onCreateFolder}><FolderPlus size={16} /> 新建文件夹</button>
      </div>
    </div>
  )
}

export function NoteList(props: Props) {
  const { entries, notes, folder, selectedPath, sort, loading, onSort, onOpenNote, onOpenFolder, onDeleteFolder, onCreateNote, onCreateFolder, onBack } = props

  const items = useMemo<Item[]>(() => {
    const visible = entries.filter((e) => !e.path.startsWith('.') && parentPath(e.path) === folder)
    const map = new Map<string, Item>()
    const noteByPath = new Map(notes.map((n) => [n.path, n]))

    for (const e of visible) {
      if (e.kind === 'folder') {
        map.set(e.path, {
          path: e.path, kind: 'folder', title: e.path.split('/').pop() || e.path,
          mtime: e.mtime, summary: '', dirty: false, pending: false,
          count: entries.filter((x) => x.kind === 'note' && x.path.startsWith(`${e.path}/`)).length,
        })
      } else {
        const local = noteByPath.get(e.path)
        map.set(e.path, {
          path: e.path, kind: 'note', title: titleFromPath(e.path), mtime: e.mtime,
          summary: excerpt(local?.content || '', 110, titleFromPath(e.path)),
          dirty: !!local?.dirty, pending: !!local?.pending, count: 0,
        })
      }
    }
    // Notes created locally but not synced yet still appear in their folder.
    for (const n of notes) {
      if (n.path.startsWith('.') || parentPath(n.path) !== folder) continue
      const entry = entries.find((e) => e.path === n.path)
      if (entry) continue
      map.set(n.path, {
        path: n.path, kind: 'note', title: titleFromPath(n.path), mtime: n.mtime,
        summary: excerpt(n.content, 110, titleFromPath(n.path)), dirty: !!n.dirty, pending: !!n.pending, count: 0,
      })
    }

    const list = [...map.values()]
    list.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      if (sort === 'name') return a.title.localeCompare(b.title, 'zh-CN')
      return b.mtime - a.mtime
    })
    return list
  }, [entries, notes, folder, sort])

  const title = folder ? folder.split('/').pop() : '全部笔记'
  const segments = folder ? folder.split('/') : []

  return (
    <section className="note-list" aria-label="笔记列表">
      <header className="list-head">
        <div className="list-title-row">
          {folder && (
            <button className="icon-btn back-btn" onClick={onBack} title="返回上级" aria-label="返回上级">
              <ArrowLeft size={18} />
            </button>
          )}
          <div className="list-title-wrap">
            <div className="breadcrumbs small">
              <button onClick={() => onOpenFolder('')}>全部</button>
              {segments.map((seg, i) => (
                <span key={`${seg}-${i}`}>
                  <ChevronRight size={12} />
                  <button onClick={() => onOpenFolder(segments.slice(0, i + 1).join('/'))}>{seg}</button>
                </span>
              ))}
            </div>
            <h2>{title}</h2>
          </div>
          <div className="list-head-actions">
            <button className="icon-btn" onClick={() => onSort(sort === 'name' ? 'mtime' : 'name')} title={sort === 'name' ? '按修改时间排序' : '按名称排序'} aria-label="切换排序">
              {sort === 'name' ? <SortAsc size={17} /> : <SortDesc size={17} />}
            </button>
            <button className="icon-btn" onClick={onCreateNote} title="新建笔记" aria-label="新建笔记"><Plus size={18} /></button>
            <button className="icon-btn" onClick={onCreateFolder} title="新建文件夹" aria-label="新建文件夹"><FolderPlus size={18} /></button>
          </div>
        </div>
        <div className="list-meta">{items.length} 项 · {sort === 'name' ? '按名称' : '按修改时间'}</div>
      </header>

      <div className="list-scroll">
        {loading ? (
          <div className="card-grid">
            {[0, 1, 2, 3, 4].map((i) => (
              <div className="note-card skeleton" key={i}>
                <span className="sk-dot" />
                <span className="sk-body"><span className="sk-line w40" /><span className="sk-line w70" /></span>
                <span className="sk-line w40" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState onCreateNote={onCreateNote} onCreateFolder={onCreateFolder} />
        ) : (
          <div className="card-grid">
            {items.map((item) => (
              <div className="note-card-wrap" key={item.path}>
                <button
                  className={`note-card ${item.kind === 'folder' ? 'folder-card' : ''} ${selectedPath === item.path ? 'selected' : ''}`}
                  onClick={() => item.kind === 'folder' ? onOpenFolder(item.path) : onOpenNote(item.path)}
                >
                  <span className="card-top">
                    {item.kind === 'folder' ? <Folder size={18} strokeWidth={1.5} /> : <FileText size={17} strokeWidth={1.5} />}
                  </span>
                  <span className="card-body">
                    <span className="card-title">{item.title}</span>
                    <span className="card-summary">{item.kind === 'folder' ? `${item.count} 篇笔记` : item.summary}</span>
                  </span>
                  <span className="card-foot">
                    {(item.dirty || item.pending) && <span className={`card-dot ${item.pending ? 'pending' : ''}`} />}
                    {formatTime(item.mtime) || (item.kind === 'folder' ? '文件夹' : '')}
                  </span>
                </button>
                {item.kind === 'folder' && (
                  <button
                    className="card-delete"
                    title="移到回收站"
                    aria-label="移到回收站"
                    onClick={() => onDeleteFolder(item.path)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
