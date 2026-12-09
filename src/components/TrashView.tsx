import { ArrowLeft, FileText, PanelLeftOpen, RotateCcw, Trash2 } from 'lucide-react'
import type { Entry } from '@shared/types'
import { formatTime } from '../lib/util'

interface Props {
  entries: Entry[]
  origins: Record<string, string>
  onRestore(path: string): void
  onPurge(path: string): void
  onBack(): void
  /** Present while the side columns are collapsed so they can be restored from here too. */
  onExpand?(): void
}

export function TrashView({ entries, origins, onRestore, onPurge, onBack, onExpand }: Props) {
  const items = entries.filter((e) => e.kind === 'note' && e.path.startsWith('.trash/'))

  function cleanName(path: string): string {
    // Server trash names look like `<timestamp>-<name>` or `<timestamp>-2-<name>`.
    const base = (origins[path] || path).split('/').pop() || path
    return base.replace(/^\d+(?:-\d+)?-/, '').replace(/\.md$/i, '')
  }

  function originLabel(path: string): string {
    return origins[path] ? origins[path].replace(/\.md$/i, '') : '原位置未知'
  }

  return (
    <section className="trash-view" aria-label="回收站">
      <header className="list-head">
        <div className="list-title-row">
          {onExpand && (
            <button className="icon-btn editor-expand-btn" onClick={onExpand} title="展开侧栏" aria-label="展开侧栏"><PanelLeftOpen size={18} /></button>
          )}
          <button className="icon-btn" onClick={onBack} title="返回" aria-label="返回"><ArrowLeft size={18} /></button>
          <div className="list-title-wrap"><h2>回收站</h2></div>
        </div>
        <div className="list-meta">{items.length} 篇笔记 · 保留 30 天后自动删除</div>
      </header>
      <div className="list-scroll">
        {items.length === 0 ? (
          <div className="empty-state compact">
            <Trash2 size={44} strokeWidth={1} opacity={0.4} />
            <h3>回收站是空的</h3>
            <p>删除的笔记会在这里保留 30 天，可随时恢复。</p>
          </div>
        ) : (
          <div className="trash-list">
            {items.map((item) => (
              <div className="trash-row" key={item.path}>
                <FileText size={17} strokeWidth={1.6} />
                <div className="trash-info">
                  <strong>{cleanName(item.path)}</strong>
                  <span>{originLabel(item.path)} · {formatTime(item.mtime)}</span>
                </div>
                <div className="trash-actions">
                  <button
                    className="icon-btn trash-action"
                    title="恢复"
                    aria-label="恢复"
                    onClick={() => onRestore(item.path)}
                  >
                    <RotateCcw size={16} />
                  </button>
                  <button
                    className="icon-btn trash-action danger"
                    title="彻底删除"
                    aria-label="彻底删除"
                    onClick={() => onPurge(item.path)}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
