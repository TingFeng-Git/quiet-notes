import type { NoteRecord } from './db'

/** Replace data-URL placeholders with the server paths returned for them. */
export function applyAssetPlaceholders(
  content: string,
  placeholders: string[],
  assets: string[],
): string {
  let out = content
  placeholders.forEach((placeholder, i) => {
    const remote = assets[i]
    if (remote) out = out.split(placeholder).join(remote)
  })
  return out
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
