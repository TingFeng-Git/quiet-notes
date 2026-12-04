import { useEffect, useMemo, useRef, useState } from 'react'
import MiniSearch from 'minisearch'
import { FileText, Search, X } from 'lucide-react'
import type { NoteRecord } from '../lib/db'
import { escapeRegExp } from '../lib/util'

interface Result {
  path: string
  title: string
  content: string
  terms: string[]
}

interface Props {
  notes: NoteRecord[]
  onClose(): void
  onOpen(path: string): void
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>
  const words = terms.filter((t) => t.length > 0).map((t) => t.toLowerCase())
  if (!words.length) return <>{text}</>
  const parts = text.split(new RegExp(`(${words.map(escapeRegExp).join('|')})`, 'gi'))
  return (
    <>
      {parts.map((part, i) => words.includes(part.toLowerCase())
        ? <mark key={i}>{part}</mark>
        : <span key={i}>{part}</span>)}
    </>
  )
}

function snippet(content: string, terms: string[]): string {
  const clean = content.replace(/[#*`>|]/g, '').replace(/\s+/g, ' ').trim()
  const lower = clean.toLowerCase()
  const hit = terms.map((t) => lower.indexOf(t.toLowerCase())).find((i) => i >= 0) ?? 0
  const start = Math.max(0, hit - 40)
  return `${start > 0 ? '…' : ''}${clean.slice(start, start + 140)}${clean.length > start + 140 ? '…' : ''}`
}

export function SearchDialog({ notes, onClose, onOpen }: Props) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const index = useMemo(() => {
    const mini = new MiniSearch({
      fields: ['title', 'content'],
      storeFields: ['path', 'title', 'content'],
      searchOptions: { boost: { title: 4 }, prefix: true, fuzzy: 0.15 },
    })
    mini.addAll(notes.filter((n) => !n.path.startsWith('.trash/')).map((n) => ({
      id: n.path,
      path: n.path,
      title: n.path.split('/').pop()?.replace(/\.md$/i, '') || n.path,
      content: n.content,
    })))
    return mini
  }, [notes])

  const results: Result[] = useMemo(() => {
    if (!query.trim()) return []
    return index.search(query.trim()).slice(0, 30).map((r) => ({
      path: String(r.path ?? r.id),
      title: String(r.title ?? ''),
      content: String(r.content ?? ''),
      terms: r.terms || [],
    }))
  }, [index, query])

  useEffect(() => { setActive(0) }, [query])
  useEffect(() => { inputRef.current?.focus() }, [])

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, results.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); onOpen(results[active].path) }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="search-dialog" onKeyDown={onKeyDown} role="dialog" aria-label="搜索笔记">
        <div className="search-input-row">
          <Search size={20} strokeWidth={1.7} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标题与正文…"
            aria-label="搜索关键词"
          />
          <button className="icon-btn" onClick={onClose} aria-label="关闭搜索"><X size={18} /></button>
        </div>
        <div className="search-results">
          {!query.trim() && (
            <div className="search-tip">
              <p>输入关键词，在本机缓存的所有笔记中全文检索。</p>
              <div><kbd>↑</kbd><kbd>↓</kbd> 选择 <kbd>↵</kbd> 打开 <kbd>esc</kbd> 关闭</div>
            </div>
          )}
          {query.trim() && results.length === 0 && <div className="search-tip">没有找到匹配的笔记。</div>}
          {results.map((r, i) => (
            <button
              key={r.path}
              className={`search-result ${i === active ? 'active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => onOpen(r.path)}
            >
              <span className="result-icon"><FileText size={17} strokeWidth={1.6} /></span>
              <span className="result-body">
                <span className="result-title"><Highlight text={r.title} terms={r.terms} /></span>
                <span className="result-path">{r.path}</span>
                <span className="result-snippet"><Highlight text={snippet(r.content, r.terms)} terms={r.terms} /></span>
              </span>
            </button>
          ))}
        </div>
        <div className="search-foot"><span>{results.length} 条结果</span><span>仅搜索本地缓存</span></div>
      </div>
    </div>
  )
}
