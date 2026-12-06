import { describe, expect, it } from 'vitest'
import type { NoteRecord } from './db'
import { applyAssetPlaceholders, mergeAfterSave, replacePairs } from './syncMerge'

function rec(content: string): NoteRecord {
  return { path: 'a.md', content, version: 'v1', mtime: 1, dirty: 1, pending: 0, updatedAt: 1 }
}

describe('applyAssetPlaceholders', () => {
  it('replaces every occurrence with the returned remote path', () => {
    const out = applyAssetPlaceholders('![x](.assets/a.png) ![y](.assets/a.png)', ['.assets/a.png'], ['.assets/real.png'])
    expect(out).toBe('![x](.assets/real.png) ![y](.assets/real.png)')
  })
  it('leaves placeholders without a remote path untouched', () => {
    expect(applyAssetPlaceholders('.assets/a.png', ['.assets/a.png'], [])).toBe('.assets/a.png')
  })
})

describe('mergeAfterSave', () => {
  it('marks clean when nothing changed during the save', () => {
    const saved = mergeAfterSave(rec('hello'), 'hello', 'v2', 42)
    expect(saved).toMatchObject({ content: 'hello', version: 'v2', mtime: 42, dirty: 0, pending: 0 })
  })
  it('keeps edits made during the save and re-marks dirty', () => {
    const saved = mergeAfterSave(rec('hello world'), 'hello', 'v2', 42)
    expect(saved.content).toBe('hello world')
    expect(saved.dirty).toBe(1)
    expect(saved.version).toBe('v2')
  })
})

describe('replacePairs with data URLs', () => {
  it('maps the data URL held by editor content onto the stored asset path', () => {
    const dataUrl = 'data:image/png;base64,aGk='
    const content = `before ![x](${dataUrl}) after`
    expect(replacePairs(content, [dataUrl], ['.assets/real.png'])).toBe('before ![x](.assets/real.png) after')
  })
})
