import type { NoteRecord } from './db'

/** Replace data-URL placeholders with the server paths returned for them. */
export function replacePairs(content: string, froms: string[], tos: string[]): string {
  let out = content
  froms.forEach((from, i) => {
    const to = tos[i]
    if (from && to) out = out.split(from).join(to)
  })
  return out
}

export function applyAssetPlaceholders(
  content: string,
  placeholders: string[],
  assets: string[],
): string {
  return replacePairs(content, placeholders, assets)
}

/**
 * Merge a successful save back into local state without losing keystrokes
 * made while the request was in flight. `latest` is re-read from the live
 * notes ref after the await; if the user edited during the save, those edits
 * stay in `content` and the note is marked dirty again for the next save.
 */
export function mergeAfterSave(
  latest: NoteRecord,
  savedContent: string,
  version: string,
  mtime: number,
): NoteRecord {
  const editedDuringSave = latest.content !== savedContent
  return {
    ...latest,
    version,
    mtime,
    dirty: editedDuringSave ? 1 : 0,
    pending: editedDuringSave ? latest.pending : 0,
    updatedAt: Date.now(),
  }
}
