import { PanelLeftOpen } from 'lucide-react'

/** Lightweight states shown before the lazy editor chunk is loaded. */

export function EmptyEditor({ onExpand }: { onExpand?: () => void } = {}) {
  return (
    <section className="editor-pane empty-editor">
      {onExpand && (
        <header className="editor-head">
          <div className="editor-head-left">
            <button className="icon-btn editor-expand-btn" onClick={onExpand} title="展开侧栏" aria-label="展开侧栏">
              <PanelLeftOpen size={19} />
            </button>
          </div>
        </header>
      )}
      <div className="editor-empty-art">
        <svg viewBox="0 0 160 120" aria-hidden="true">
          <rect x="18" y="16" width="100" height="88" rx="10" fill="currentColor" opacity=".05" />
          <rect x="28" y="12" width="100" height="88" rx="10" fill="var(--surface)" stroke="currentColor" strokeWidth="1.5" opacity=".6" />
          <line x1="46" y1="40" x2="108" y2="40" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".4" />
          <line x1="46" y1="56" x2="98" y2="56" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".3" />
          <line x1="46" y1="70" x2="112" y2="70" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".3" />
          <line x1="46" y1="84" x2="84" y2="84" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".3" />
        </svg>
      </div>
      <h2>选一篇笔记，开始安静地写</h2>
      <p>左侧挑选，或者按 <kbd>⌘ K</kbd> 搜索。</p>
    </section>
  )
}

export function EditorSkeleton() {
  return (
    <section className="editor-pane editor-loading" aria-label="编辑器加载中" aria-busy="true">
      <header className="editor-head">
        <div className="editor-head-left"><span className="sk-line w40" /></div>
        <div className="editor-head-right">
          <span className="sk-line w60" />
          <span className="sk-line w40" />
        </div>
      </header>
      <div className="format-bar" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => <span className="sk-tool" key={i} />)}
      </div>
      <div className="editor-scroll">
        <div className="paper-sheet">
          <span className="sk-line title" />
          <span className="sk-line w60" />
          <span className="sk-line w90" />
          <span className="sk-line w80" />
          <span className="sk-line w70" />
          <span className="sk-line w90" />
          <span className="sk-line w50" />
        </div>
      </div>
    </section>
  )
}
