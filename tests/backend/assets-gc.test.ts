import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAssetGc } from '../../server/assetsGc'
import { FileStore } from '../../server/store'

const DAY = 24 * 60 * 60 * 1000
/** 1x1 transparent PNG. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG, 'base64').length

let vault: string
let store: FileStore

beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'quietnotes-gc-'))
  store = new FileStore(vault, { seed: false })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(vault, { recursive: true, force: true })
})

/** Store an asset and stamp its mtime, so age checks are deterministic. */
async function addAsset(name: string, mtime: number): Promise<string> {
  const path = await store.putAsset({ name, data: PNG, mime: 'image/png' })
  const when = new Date(mtime)
  utimesSync(join(vault, path), when, when)
  return path
}

async function addNote(path: string, content: string): Promise<void> {
  await store.create({ path, content })
}

describe('附件清理 GC', () => {
  const now = Date.UTC(2026, 0, 1)
  const oldMtime = now - 60 * DAY
  const youngMtime = now - 5 * DAY

  it('保留被笔记（含回收站）引用的附件', async () => {
    const kept = await addAsset('kept.png', oldMtime)
    const trashed = await addAsset('trashed.png', oldMtime)
    const orphan = await addAsset('orphan.png', oldMtime)
    await addNote('笔记.md', '![a](.assets/kept.png)')
    await addNote('.trash/1700000000000-old.md', '![b](.assets/trashed.png)')

    const report = await runAssetGc(store, { graceDays: 30, dryRun: true, now })

    expect(report.errors).toEqual([])
    expect(report.scannedNotes).toBe(2)
    expect(report.referencedAssets).toBe(2)
    expect(report.orphanAssets).toBe(1)
    expect(report.candidates.map((candidate) => candidate.path)).toEqual([orphan])
    expect(report.candidates[0]!.referencedBy).toEqual([])
    expect(existsSync(join(vault, kept))).toBe(true)
    expect(existsSync(join(vault, trashed))).toBe(true)
  })

  it('合法文件名含空格/引号/#/编码路径时仍视为被引用', async () => {
    const space = await addAsset('图 1.png', oldMtime)
    const quote = await addAsset("it's.png", oldMtime)
    const hash = await addAsset('a#b.png', oldMtime)
    const encoded = await addAsset('encoded.png', oldMtime)
    await addNote(
      'refs.md',
      [
        '<img src=".assets/图 1.png">',
        "![](.assets/it's.png)",
        '<img src=".assets/a#b.png">',
        '![](.assets%2Fencoded.png)',
      ].join('\n'),
    )

    const report = await runAssetGc(store, { graceDays: 30, dryRun: true, now })

    expect(report.errors).toEqual([])
    expect(report.referencedAssets).toBe(4)
    expect(report.orphanAssets).toBe(0)
    expect(report.candidates).toEqual([])
    for (const path of [space, quote, hash, encoded]) {
      expect(existsSync(join(vault, path))).toBe(true)
    }
  })

  it('读取笔记失败时中止，零删除', async () => {
    const orphan = await addAsset('orphan.png', oldMtime)
    await addNote('a.md', '')
    vi.spyOn(store, 'read').mockRejectedValueOnce(new Error('boom'))

    const report = await runAssetGc(store, { graceDays: 30, dryRun: false, now })

    expect(report.errors.join()).toContain('boom')
    expect(report.deletedAssets).toBe(0)
    expect(existsSync(join(vault, orphan))).toBe(true)
  })

  it('未过宽限期的孤儿不删，超过宽限期才进入候选', async () => {
    const young = await addAsset('young.png', youngMtime)
    const old = await addAsset('old.png', oldMtime)
    await addNote('空.md', '没有附件')

    const report = await runAssetGc(store, { graceDays: 30, dryRun: true, now })

    expect(report.candidates.map((candidate) => candidate.path)).toEqual([old])
    expect(report.candidates.some((candidate) => candidate.path === young)).toBe(false)
    expect(report.eligibleAssets).toBe(1)
  })

  it('dry-run 不删除，apply 删除过期孤儿并保留引用', async () => {
    const orphan = await addAsset('orphan.png', oldMtime)
    const kept = await addAsset('kept.png', oldMtime)
    await addNote('笔记.md', '![](/.assets/kept.png)')

    const dry = await runAssetGc(store, { graceDays: 30, dryRun: true, now })
    expect(dry.deletedAssets).toBe(0)
    expect(existsSync(join(vault, orphan))).toBe(true)

    const applied = await runAssetGc(store, { graceDays: 30, dryRun: false, now })
    expect(applied.errors).toEqual([])
    expect(applied.deletedAssets).toBe(1)
    expect(applied.deletedBytes).toBe(PNG_BYTES)
    expect(existsSync(join(vault, orphan))).toBe(false)
    expect(existsSync(join(vault, kept))).toBe(true)
  })

  it('没有笔记时中止，零删除', async () => {
    const orphan = await addAsset('orphan.png', oldMtime)

    const report = await runAssetGc(store, { graceDays: 30, dryRun: false, now })

    expect(report.errors).toContain('没有扫描到任何笔记，已中止')
    expect(report.deletedAssets).toBe(0)
    expect(existsSync(join(vault, orphan))).toBe(true)
  })

  it('maxDeletes 限制单轮删除数量', async () => {
    const paths = [
      await addAsset('a.png', oldMtime),
      await addAsset('b.png', oldMtime),
      await addAsset('c.png', oldMtime),
    ]
    await addNote('空.md', '')

    const report = await runAssetGc(store, { graceDays: 30, dryRun: false, maxDeletes: 2, now })

    expect(report.eligibleAssets).toBe(3)
    expect(report.deletedAssets).toBe(2)
    expect(paths.filter((path) => existsSync(join(vault, path)))).toHaveLength(1)
  })

  it('报告统计数量与字节数', async () => {
    const referenced = await addAsset('ref.png', oldMtime)
    const eligible = await addAsset('old.png', oldMtime)
    await addAsset('young.png', youngMtime)
    await addNote('笔记.md', `![](${referenced})`)

    const report = await runAssetGc(store, { graceDays: 30, dryRun: true, now })

    expect(report.totalAssets).toBe(3)
    expect(report.totalBytes).toBe(PNG_BYTES * 3)
    expect(report.referencedAssets).toBe(1)
    expect(report.orphanAssets).toBe(2)
    expect(report.eligibleAssets).toBe(1)
    expect(report.reclaimableBytes).toBe(PNG_BYTES)
    expect(report.deletedBytes).toBe(0)
    expect(report.candidates).toEqual([
      { path: eligible, size: PNG_BYTES, mtime: oldMtime, referencedBy: [] },
    ])
  })

  it('删除前二次扫描会纳入期间新建的笔记', async () => {
    const orphan = await addAsset('late.png', oldMtime)
    await addNote('空.md', '')
    const originalList = store.list.bind(store)
    let calls = 0
    vi.spyOn(store, 'list').mockImplementation(async () => {
      calls++
      if (calls === 2) {
        // A note created after the first scan already points at the asset.
        await store.write({ path: 'late.md', content: `![](${orphan})`, baseVersion: '' })
      }
      return originalList()
    })

    const report = await runAssetGc(store, { graceDays: 30, dryRun: false, now })

    expect(report.errors).toEqual([])
    expect(report.deletedAssets).toBe(0)
    expect(existsSync(join(vault, orphan))).toBe(true)
  })

  it('apply 要求至少 1 天宽限期，dry-run 允许 0', async () => {
    await addAsset('orphan.png', oldMtime)
    await addNote('空.md', '')

    const applied = await runAssetGc(store, { graceDays: 0, dryRun: false, now })
    expect(applied.deletedAssets).toBe(0)
    expect(applied.errors.join()).toContain('宽限期')

    const dry = await runAssetGc(store, { graceDays: 0, dryRun: true, now })
    expect(dry.errors).toEqual([])
    expect(dry.eligibleAssets).toBe(1)
  })
})
