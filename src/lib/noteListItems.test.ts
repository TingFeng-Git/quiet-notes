import { describe, expect, it } from 'vitest'
import type { Entry } from '@shared/types'
import type { NoteRecord } from './db'
import { buildNoteListItems } from './noteListItems'

function entry(path: string, mtime: number): Entry {
  return { path, kind: 'note', version: 'v1', mtime, size: 10 }
}

function note(path: string, mtime: number, extra: Partial<NoteRecord> = {}): NoteRecord {
  return { path, content: '正文', version: '', mtime, dirty: 0, pending: 0, updatedAt: mtime, ...extra }
}

const ENTRIES: Entry[] = [
  entry('根目录笔记.md', 300),
  entry('工作/周报.md', 200),
  entry('工作/项目/深层笔记.md', 100),
  entry('.trash/已删.md', 400),
]

describe('all-notes aggregation', () => {
  it('root scope aggregates notes from every folder and skips hidden paths', () => {
    const items = buildNoteListItems(ENTRIES, [], '', 'mtime')
    expect(items.map((i) => i.path)).toEqual(['根目录笔记.md', '工作/周报.md', '工作/项目/深层笔记.md'])
    expect(items.map((i) => i.folder)).toEqual(['', '工作', '工作/项目'])
  })

  it('folder scope still lists direct notes only', () => {
    const items = buildNoteListItems(ENTRIES, [], '工作', 'mtime')
    expect(items.map((i) => i.path)).toEqual(['工作/周报.md'])
  })

  it('local-only notes appear in root scope and their own folder, not elsewhere', () => {
    const notes = [note('杂记/本地笔记.md', 500, { dirty: 1 })]
    expect(buildNoteListItems([], notes, '', 'mtime').map((i) => i.path)).toEqual(['杂记/本地笔记.md'])
    expect(buildNoteListItems([], notes, '杂记', 'mtime')).toHaveLength(1)
    expect(buildNoteListItems([], notes, '工作', 'mtime')).toHaveLength(0)
  })

  it('does not duplicate a note present in both entries and local records', () => {
    const items = buildNoteListItems([entry('工作/周报.md', 200)], [note('工作/周报.md', 200, { dirty: 1 })], '', 'mtime')
    expect(items).toHaveLength(1)
    expect(items[0].dirty).toBe(true)
  })
})
