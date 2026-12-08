import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QiniuStore } from '../../cloudflare/qiniu/store'
import { MockKodo } from './mock-kodo'

const BUCKET = 'quiet-notes'
let kodo: MockKodo

function makeStore(): QiniuStore {
  return new QiniuStore(
    {
      endpoint: 'https://s3.cn-east-1.qiniucs.com',
      region: 'cn-east-1',
      bucket: BUCKET,
      accessKey: 'ak',
      secretKey: 'sk',
    },
    { accessKey: 'ak', secretKey: 'sk', bucket: BUCKET },
  )
}

beforeEach(() => {
  kodo = new MockKodo(BUCKET, BUCKET)
  vi.stubGlobal('fetch', kodo.fetch)
})

describe('QiniuStore notes', () => {
  it('creates, lists and reads a note with a consistent version', async () => {
    const store = makeStore()
    const created = await store.create({ path: '开始.md', content: '# 开始\n' })
    expect(created.path).toBe('开始.md')
    expect(created.size).toBe(Buffer.byteLength('# 开始\n'))

    const tree = await store.list()
    expect(tree).toEqual([
      expect.objectContaining({ path: '开始.md', kind: 'note', version: created.version }),
    ])

    const note = await store.read('开始.md')
    expect(note?.content).toBe('# 开始\n')
    expect(note?.version).toBe(created.version)
    expect(note?.mtime).toBeGreaterThan(0)
  })

  it('rejects a save based on a stale version and returns the current body', async () => {
    const store = makeStore()
    const first = await store.create({ path: 'a.md', content: 'v1' })
    const saved = await store.write({ path: 'a.md', content: 'v2', baseVersion: first.version })
    expect('error' in saved).toBe(false)

    const stale = await store.write({ path: 'a.md', content: 'v3', baseVersion: first.version })
    expect(stale).toMatchObject({
      error: 'conflict',
      current: { path: 'a.md', content: 'v2' },
    })

    const fresh = await store.write({ path: 'a.md', content: 'v3', baseVersion: saved.note.version })
    expect('error' in fresh).toBe(false)
    if (!('error' in fresh)) expect(fresh.note.version).toBe((await store.read('a.md'))?.version)
  })

  it('treats an empty baseVersion as create-only', async () => {
    const store = makeStore()
    await store.create({ path: 'a.md', content: 'v1' })
    const result = await store.write({ path: 'a.md', content: 'v2', baseVersion: '' })
    expect(result).toMatchObject({ error: 'conflict', current: { content: 'v1' } })
  })

  it('creates parent folder markers for nested notes', async () => {
    const store = makeStore()
    await store.create({ path: '工作/周报/第 1 周.md', content: 'x' })
    const paths = (await store.list()).map((entry) => `${entry.kind}:${entry.path}`)
    expect(paths).toContain('folder:工作')
    expect(paths).toContain('folder:工作/周报')
    expect(paths).toContain('note:工作/周报/第 1 周.md')
  })

  it('moves a note and a folder', async () => {
    const store = makeStore()
    await store.create({ path: '工作/周报.md', content: 'x' })
    await store.create({ path: '工作/日志.md', content: 'y' })

    await store.move({ from: '工作/周报.md', to: '归档/周报.md' })
    expect(await store.read('工作/周报.md')).toBeNull()
    expect((await store.read('归档/周报.md'))?.content).toBe('x')

    await store.move({ from: '工作', to: '旧工作' })
    expect(await store.read('旧工作/日志.md')).not.toBeNull()
    expect((await store.list()).some((entry) => entry.path.startsWith('工作'))).toBe(false)
  })

  it('moves notes into .trash and purges them', async () => {
    const store = makeStore()
    await store.create({ path: 'a.md', content: 'bye' })
    await store.remove('a.md', false)

    const tree = await store.list()
    const trashed = tree.find((entry) => entry.path.startsWith('.trash/') && entry.kind === 'note')
    expect(trashed?.path).toMatch(/^\.trash\/\d+-a\.md$/)
    expect(await store.read('a.md')).toBeNull()
    expect(await store.read(trashed!.path)).not.toBeNull()

    await store.remove(trashed!.path, true)
    expect((await store.list()).some((entry) => entry.path === trashed!.path)).toBe(false)
  })

  it('validation failures carry statusCode 400 (shared HTTP contract)', async () => {
    const store = makeStore()
    await expect(store.move({ from: '不存在.md', to: 'x.md' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(store.remove('不存在.md', false)).rejects.toMatchObject({ statusCode: 400 })
    await expect(store.write({ path: 'a.txt', content: 'x', baseVersion: '' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(store.read('../evil.md')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('an invalid attachment rejects the save before the note is written', async () => {
    const store = makeStore()
    await expect(store.write({
      path: '带图.md',
      content: 'x',
      baseVersion: '',
      assets: [{ name: 'evil.svg', data: Buffer.from('x').toString('base64'), mime: 'image/png' }],
    })).rejects.toMatchObject({ statusCode: 400 })
    expect(await store.read('带图.md')).toBeNull()
  })

  it('cleans up only expired trash entries', async () => {
    const store = makeStore()
    const now = Date.now()
    const add = (key: string, content: string) => {
      kodo.objects.set(key, {
        bytes: new TextEncoder().encode(content),
        mtime: now,
        contentType: 'text/markdown',
        etag: `seed-${key}`,
      })
    }
    add('.trash/1000000000000-old.md', 'old')
    add(`.trash/${now}-new.md`, 'new')

    expect(await store.cleanupTrash(0)).toBe(0)
    expect(await store.cleanupTrash(30)).toBe(1)
    expect(kodo.objects.has('.trash/1000000000000-old.md')).toBe(false)
    expect(kodo.objects.has(`.trash/${now}-new.md`)).toBe(true)
  })
})

describe('QiniuStore assets', () => {
  it('stores and reads an image with its MIME type', async () => {
    const store = makeStore()
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const key = await store.putAsset({ name: 'a.png', data: bytes.toString('base64'), mime: 'image/png' })
    expect(key).toBe('.assets/a.png')

    const asset = await store.readAsset(key)
    expect(asset?.mime).toBe('image/png')
    expect(Buffer.from(asset!.data).equals(bytes)).toBe(true)
  })

  it('uploads attachments larger than 4 MB through multipart', async () => {
    const store = makeStore()
    const bytes = Buffer.alloc(5 * 1024 * 1024, 7)
    const key = await store.putAsset({ name: 'big.png', data: bytes.toString('base64'), mime: 'image/png' })

    const stored = kodo.objects.get(key)
    expect(stored?.bytes.byteLength).toBe(bytes.byteLength)
    expect(stored?.bytes[0]).toBe(7)
    expect(stored?.bytes[bytes.byteLength - 1]).toBe(7)

    const asset = await store.readAsset(key)
    expect(asset?.data.byteLength).toBe(bytes.byteLength)
  })

  it('rejects an asset whose name is not a plain file name', async () => {
    const store = makeStore()
    await expect(
      store.putAsset({ name: '../evil.png', data: 'aGk=', mime: 'image/png' }),
    ).rejects.toThrow('附件名非法')
  })

  it('lists stored assets and deletes them idempotently', async () => {
    const store = makeStore()
    const a = await store.putAsset({ name: 'a.png', data: Buffer.from('a').toString('base64'), mime: 'image/png' })
    const b = await store.putAsset({ name: 'bb.png', data: Buffer.from('bb').toString('base64'), mime: 'image/png' })

    // Folder markers and nested keys are not assets.
    kodo.objects.set('.assets/', {
      bytes: new Uint8Array(0),
      mtime: Date.now(),
      contentType: 'application/x-directory',
      etag: 'folder-marker',
    })
    kodo.objects.set('.assets/nested/c.png', {
      bytes: new Uint8Array(1),
      mtime: Date.now(),
      contentType: 'image/png',
      etag: 'nested',
    })

    const assets = await store.listAssets()
    expect(assets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: a, size: 1 }),
        expect.objectContaining({ path: b, size: 2 }),
      ]),
    )
    expect(assets.map((asset) => asset.path).sort()).toEqual(['.assets/a.png', '.assets/bb.png'])

    await store.deleteAssets([a])
    expect((await store.listAssets()).map((asset) => asset.path)).toEqual(['.assets/bb.png'])
    expect(kodo.objects.has(b)).toBe(true)
    expect(kodo.objects.has(a)).toBe(false)

    // Qiniu's 612 ("object not found") is tolerated.
    await expect(store.deleteAssets(['.assets/missing.png'])).resolves.toBeUndefined()
    await expect(store.deleteAssets(['.assets/../evil.png'])).rejects.toMatchObject({ statusCode: 400 })
  })
})
