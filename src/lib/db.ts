import Dexie, { type Table } from 'dexie'
import type { Entry } from '@shared/types'

export interface NoteRecord {
  path: string
  content: string
  /** Version of the server content this note is based on. '' for a new note. */
  version: string
  mtime: number
  /** 1 = local edits not yet synced. */
  dirty: number
  /** 1 = edits made while offline; uploaded automatically when online returns. */
  pending: number
  updatedAt: number
}

export interface MetaRecord {
  key: string
  value: unknown
}

class QuietNotesDB extends Dexie {
  notes!: Table<NoteRecord, string>
  meta!: Table<MetaRecord, string>

  constructor() {
    super('quiet-notes')
    this.version(1).stores({
      notes: 'path, updatedAt, mtime, dirty, pending',
      meta: 'key',
    })
  }
}

export const db = new QuietNotesDB()

export async function loadNotes(): Promise<NoteRecord[]> {
  return db.notes.toArray()
}

export async function putNote(note: NoteRecord): Promise<void> {
  await db.notes.put(note)
}

export async function putNotes(notes: NoteRecord[]): Promise<void> {
  if (!notes.length) return
  await db.notes.bulkPut(notes)
}

export async function dropNote(path: string): Promise<void> {
  await db.notes.delete(path)
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key)
  return row ? (row.value as T) : fallback
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await db.meta.put({ key, value })
}

export async function removeMeta(key: string): Promise<void> {
  await db.meta.delete(key)
}

export async function getTrashOrigins(): Promise<Record<string, string>> {
  return getMeta<Record<string, string>>('trashOrigins', {})
}
