import { parentPath, titleFromPath } from '@shared/paths'
import type { Entry } from '@shared/types'
import type { NoteRecord } from './db'
import { excerpt } from './util'

export interface NoteListItem {
  path: string
  title: string
  /** Containing folder path; '' for notes at the vault root. */
  folder: string
  mtime: number
  summary: string
  dirty: boolean
  pending: boolean
}

/** '' is "全部笔记" and aggregates every folder; a specific folder lists direct notes only. */
export function inListScope(path: string, folder: string): boolean {
  return folder === '' || parentPath(path) === folder
}

export function buildNoteListItems(
  entries: Entry[],
  notes: NoteRecord[],
  folder: string,
  sort: 'name' | 'mtime',
): NoteListItem[] {
  // Folders live in the sidebar tree; this list is notes only.
  const visible = entries.filter((e) => e.kind === 'note' && !e.path.startsWith('.') && inListScope(e.path, folder))
  const map = new Map<string, NoteListItem>()
  const noteByPath = new Map(notes.map((n) => [n.path, n]))

  for (const e of visible) {
    const local = noteByPath.get(e.path)
    map.set(e.path, {
      path: e.path, title: titleFromPath(e.path), folder: parentPath(e.path), mtime: e.mtime,
      summary: excerpt(local?.content || '', 110, titleFromPath(e.path)),
      dirty: !!local?.dirty, pending: !!local?.pending,
    })
  }
  // Notes created locally but not synced yet still appear in scope.
  for (const n of notes) {
    if (n.path.startsWith('.') || !inListScope(n.path, folder)) continue
    const entry = entries.find((e) => e.path === n.path)
    if (entry) continue
    map.set(n.path, {
      path: n.path, title: titleFromPath(n.path), folder: parentPath(n.path), mtime: n.mtime,
      summary: excerpt(n.content, 110, titleFromPath(n.path)), dirty: !!n.dirty, pending: !!n.pending,
    })
  }

  const list = [...map.values()]
  list.sort((a, b) => {
    if (sort === 'name') return a.title.localeCompare(b.title, 'zh-CN')
    return b.mtime - a.mtime
  })
  return list
}
