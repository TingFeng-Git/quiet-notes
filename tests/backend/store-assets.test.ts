import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileStore } from '../../server/store'

let vault: string
let store: FileStore

function bytesOf(text: string): string {
  return Buffer.from(text).toString('base64')
}

beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'quiet-assets-'))
  store = new FileStore(vault, { seed: false })
})

afterEach(() => {
  rmSync(vault, { recursive: true, force: true })
})

describe('FileStore.listAssets', () => {
  it('lists regular files under .assets with size and mtime', async () => {
    expect(await store.listAssets()).toEqual([])

    const path = await store.putAsset({ name: 'a.png', data: bytesOf('hello'), mime: 'image/png' })
    expect(path).toBe('.assets/a.png')

    const assets = await store.listAssets()
    expect(assets).toHaveLength(1)
    expect(assets[0]).toMatchObject({ path: '.assets/a.png', size: 5 })
    expect(assets[0]!.mtime).toBeGreaterThan(0)
  })

  it('ignores subdirectories and other files outside .assets', async () => {
    await store.putAsset({ name: 'a.png', data: bytesOf('x'), mime: 'image/png' })
    writeFileSync(join(vault, 'note.md'), 'note')

    expect((await store.listAssets()).map((asset) => asset.path)).toEqual(['.assets/a.png'])
  })
})

describe('FileStore.deleteAssets', () => {
  it('deletes only the requested assets', async () => {
    await store.putAsset({ name: 'a.png', data: bytesOf('a'), mime: 'image/png' })
    await store.putAsset({ name: 'b.png', data: bytesOf('b'), mime: 'image/png' })

    await store.deleteAssets(['.assets/a.png'])

    expect((await store.listAssets()).map((asset) => asset.path)).toEqual(['.assets/b.png'])
    expect(await store.readAsset('a.png')).toBeNull()
    expect(await store.readAsset('b.png')).not.toBeNull()
  })

  it('treats a missing asset as already deleted', async () => {
    await expect(store.deleteAssets(['.assets/missing.png'])).resolves.toBeUndefined()
  })

  it('rejects traversal and non-asset paths without deleting anything', async () => {
    writeFileSync(join(vault, 'evil.png'), 'keep me')

    await expect(store.deleteAssets(['.assets/../evil.png'])).rejects.toMatchObject({ statusCode: 400 })
    await expect(store.deleteAssets(['evil.png'])).rejects.toMatchObject({ statusCode: 400 })
    expect(existsSync(join(vault, 'evil.png'))).toBe(true)
  })
})
