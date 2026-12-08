import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../server/app'
import { loadConfig, type Config } from '../../server/config'
import { FileStore } from '../../server/store'
import {
  API_VERSION,
  type Entry,
  type NotePayload,
  type NoteStore,
  type SyncConflict,
  type SyncSuccess,
  type TreeResponse,
} from '../../shared/types'

let vault: string
let store: FileStore
let app: FastifyInstance
let token: string

function configFor(vaultPath: string, password = 'quietnotes'): Config {
  return {
    password,
    vaultPath,
    port: 3000,
    host: '127.0.0.1',
    isProduction: false,
    trashRetentionDays: 30,
    assetGcDays: 0,
    assetGcMaxDeletes: 500,
  }
}

function auth(): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

function noteUrl(path: string): string {
  return `/api/note?path=${encodeURIComponent(path)}`
}

async function login(password = 'quietnotes'): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/login', payload: { password } })
  expect(res.statusCode).toBe(200)
  return (res.json() as { token: string }).token
}

async function createNote(path: string, content: string) {
  return app.inject({
    method: 'POST',
    url: '/api/note',
    headers: auth(),
    payload: { path, content },
  })
}

async function readNote(path: string) {
  return app.inject({ method: 'GET', url: noteUrl(path), headers: auth() })
}

async function sync(path: string, content: string, baseVersion: string) {
  return app.inject({
    method: 'POST',
    url: '/api/sync',
    headers: auth(),
    payload: { path, content, baseVersion },
  })
}

beforeEach(async () => {
  vault = mkdtempSync(join(tmpdir(), 'quietnotes-test-'))
  store = new FileStore(vault, { seed: false })
  app = buildApp(store, configFor(vault))
  token = await login()
})

afterEach(async () => {
  await app.close()
  rmSync(vault, { recursive: true, force: true })
})

describe('认证', () => {
  it('正确密码登录返回可用 token，错误密码返回 401', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { password: 'wrong' },
    })
    expect(bad.statusCode).toBe(401)
    expect(bad.json().error).toBe('invalid_password')

    const good = await app.inject({
      method: 'POST',
      url: '/api/login',
      payload: { password: 'quietnotes' },
    })
    expect(good.statusCode).toBe(200)
    const issued = (good.json() as { token: string }).token
    expect(issued.split('.')).toHaveLength(2)

    const tree = await app.inject({
      method: 'GET',
      url: '/api/tree',
      headers: { authorization: `Bearer ${issued}` },
    })
    expect(tree.statusCode).toBe(200)
  })

  it('未鉴权访问受保护接口返回 401，health 不需要鉴权', async () => {
    const tree = await app.inject({ method: 'GET', url: '/api/tree' })
    expect(tree.statusCode).toBe(401)
    expect(tree.json().error).toBe('unauthorized')

    const health = await app.inject({ method: 'GET', url: '/api/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json()).toEqual({ ok: true, version: API_VERSION })
  })
})

describe('笔记与树', () => {
  it('树接口返回笔记与文件夹 Entry', async () => {
    const folder = await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: auth(),
      payload: { path: '工作' },
    })
    expect(folder.statusCode).toBe(200)
    expect((folder.json() as Entry).kind).toBe('folder')

    const created = await createNote('工作/周报.md', '# 周报')
    expect(created.statusCode).toBe(200)

    const res = await app.inject({ method: 'GET', url: '/api/tree', headers: auth() })
    expect(res.statusCode).toBe(200)
    const entries = (res.json() as TreeResponse).entries
    expect(entries.find((e) => e.path === '工作' && e.kind === 'folder')).toBeTruthy()
    const note = entries.find((e) => e.path === '工作/周报.md')
    expect(note?.kind).toBe('note')
    expect(note?.version).toMatch(/^[0-9a-f]{64}$/)
    expect(note?.size).toBe(Buffer.byteLength('# 周报'))
  })

  it('创建、读取与保存笔记（版本号更新）', async () => {
    const created = await createNote('想法.md', 'hello')
    expect(created.statusCode).toBe(200)
    const entry = created.json() as Entry
    expect(entry.path).toBe('想法.md')
    expect(entry.version).toMatch(/^[0-9a-f]{64}$/)

    const read = await readNote('想法.md')
    expect(read.statusCode).toBe(200)
    const payload = read.json() as NotePayload
    expect(payload.content).toBe('hello')
    expect(payload.version).toBe(entry.version)

    const saved = await sync('想法.md', 'hello world', payload.version)
    expect(saved.statusCode).toBe(200)
    const result = saved.json() as SyncSuccess
    expect(result.note.content).toBe('hello world')
    expect(result.note.version).not.toBe(payload.version)
    expect((await readNote('想法.md')).json<NotePayload>().content).toBe('hello world')
  })

  it('同名创建会自动去重', async () => {
    const first = await createNote('重复.md', 'a')
    const second = await createNote('重复.md', 'b')
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    expect((second.json() as Entry).path).toBe('重复 (2).md')
  })

  it('陈旧 baseVersion 与空 baseVersion 覆盖已存在笔记都返回 409', async () => {
    await createNote('冲突.md', 'v1')
    const original = (await readNote('冲突.md')).json<NotePayload>()

    const firstSave = await sync('冲突.md', 'v2', original.version)
    expect(firstSave.statusCode).toBe(200)

    const stale = await sync('冲突.md', 'v3', original.version)
    expect(stale.statusCode).toBe(409)
    const conflict = stale.json() as SyncConflict
    expect(conflict.error).toBe('conflict')
    expect(conflict.current.content).toBe('v2')
    expect(conflict.current.version).toMatch(/^[0-9a-f]{64}$/)

    const overwrite = await sync('冲突.md', 'v4', '')
    expect(overwrite.statusCode).toBe(409)
    expect((overwrite.json() as SyncConflict).current.content).toBe('v2')
  })

  it('拒绝路径穿越、绝对路径和非 .md 路径', async () => {
    for (const path of ['../etc/passwd', '/etc/passwd', '工作/../../x.md']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/note?path=${encodeURIComponent(path)}`,
        headers: auth(),
      })
      expect(res.statusCode).toBe(400)
    }

    const traversal = await app.inject({
      method: 'POST',
      url: '/api/note',
      headers: auth(),
      payload: { path: '../evil.md' },
    })
    expect(traversal.statusCode).toBe(400)

    const badExt = await createNote('bad.txt', 'x')
    expect(badExt.statusCode).toBe(400)

    const absoluteFolder = await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: auth(),
      payload: { path: '/tmp/evil' },
    })
    expect(absoluteFolder.statusCode).toBe(400)
  })

  it('拒绝指向仓库外部的符号链接', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'quietnotes-outside-'))
    try {
      writeFileSync(join(outside, 'secret.md'), 'secret')
      symlinkSync(outside, join(vault, 'link'))
      await expect(store.read('link/secret.md')).rejects.toThrow(/越界/)
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('移动与删除', () => {
  it('移动笔记/文件夹，删除到回收站，purge 时物理删除', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: auth(),
      payload: { path: '工作' },
    })
    await createNote('工作/记录.md', 'content')

    const moved = await app.inject({
      method: 'PATCH',
      url: '/api/move',
      headers: auth(),
      payload: { from: '工作/记录.md', to: '归档/记录.md' },
    })
    expect(moved.statusCode).toBe(200)
    expect((await readNote('归档/记录.md')).statusCode).toBe(200)
    expect((await readNote('工作/记录.md')).statusCode).toBe(404)

    const movedFolder = await app.inject({
      method: 'PATCH',
      url: '/api/move',
      headers: auth(),
      payload: { from: '工作', to: '旧工作' },
    })
    expect(movedFolder.statusCode).toBe(200)

    const loop = await app.inject({
      method: 'PATCH',
      url: '/api/move',
      headers: auth(),
      payload: { from: '归档', to: '归档/子' },
    })
    expect(loop.statusCode).toBe(400)

    const removed = await app.inject({
      method: 'DELETE',
      url: noteUrl('归档/记录.md'),
      headers: auth(),
    })
    expect(removed.statusCode).toBe(200)
    expect((await readNote('归档/记录.md')).statusCode).toBe(404)
    const trashNames = readdirSync(join(vault, '.trash'))
    expect(trashNames.some((name) => name.endsWith('-记录.md'))).toBe(true)

    const purged = await app.inject({
      method: 'DELETE',
      url: `${noteUrl('旧工作')}&purge=true`,
      headers: auth(),
    })
    expect(purged.statusCode).toBe(200)
    expect(existsSync(join(vault, '旧工作'))).toBe(false)
  })
})

describe('附件', () => {
  it('上传附件并通过 ?token= 读取，非法 MIME 被拒', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: auth(),
      payload: {
        path: '图片.md',
        content: '![](x)',
        baseVersion: '',
        assets: [{ name: 'x.png', data: png.toString('base64'), mime: 'image/png' }],
      },
    })
    expect(syncRes.statusCode).toBe(200)
    const result = syncRes.json() as SyncSuccess
    expect(result.assets).toHaveLength(1)
    const assetPath = result.assets[0]!
    expect(assetPath.startsWith('.assets/')).toBe(true)

    const res = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(assetPath)}&token=${encodeURIComponent(token)}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('image/png')
    expect(res.rawPayload).toEqual(png)

    const bad = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: auth(),
      payload: {
        path: '坏附件.md',
        content: 'x',
        baseVersion: '',
        assets: [{ name: 'x.exe', data: png.toString('base64'), mime: 'application/octet-stream' }],
      },
    })
    expect(bad.statusCode).toBe(400)
  })
})

describe('首次启动', () => {
  it('空仓库写入「开始使用.md」种子笔记', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'quietnotes-seed-'))
    try {
      const seeded = new FileStore(fresh)
      const entries = await seeded.list()
      expect(entries.some((e) => e.path === '开始使用.md' && e.kind === 'note')).toBe(true)
      const note = await seeded.read('开始使用.md')
      expect(note?.content).toContain('编辑')
      expect(note?.content).toContain('搜索')
      expect(note?.content).toContain('多端同步')
      expect(note?.content).toContain('冲突')
    } finally {
      rmSync(fresh, { recursive: true, force: true })
    }
  })
})

describe('并发与原子性', () => {
  it('同一 baseVersion 并发写入只有一个成功，最终内容来自成功方', async () => {
    await createNote('并发.md', 'v0')
    const base = (await readNote('并发.md')).json<NotePayload>().version

    const [a, b] = await Promise.all([
      sync('并发.md', 'winner', base),
      sync('并发.md', 'loser', base),
    ])
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409])
    const winner = a.statusCode === 200 ? a.json<SyncSuccess>() : b.json<SyncSuccess>()

    const final = (await readNote('并发.md')).json<NotePayload>()
    expect(final.content).toBe('winner')
    expect(final.version).toBe(winner.note.version)
  })

  it('附件校验失败时笔记保持原样（包含批量中部分非法的情况）', async () => {
    await createNote('安全.md', 'original')
    const before = (await readNote('安全.md')).json<NotePayload>()
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

    const bad = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: auth(),
      payload: {
        path: '安全.md',
        content: 'HACKED',
        baseVersion: before.version,
        assets: [
          { name: 'ok.png', data: png.toString('base64'), mime: 'image/png' },
          { name: 'bad.exe', data: png.toString('base64'), mime: 'application/octet-stream' },
        ],
      },
    })
    expect(bad.statusCode).toBe(400)

    const after = (await readNote('安全.md')).json<NotePayload>()
    expect(after.content).toBe('original')
    expect(after.version).toBe(before.version)
    expect(after.mtime).toBe(before.mtime)
  })

  it('2MiB 笔记可以保存成功（bodyLimit 足够大）', async () => {
    const content = 'x'.repeat(2 * 1024 * 1024)
    const res = await sync('大笔记.md', content, '')
    expect(res.statusCode).toBe(200)
    const saved = res.json<SyncSuccess>()
    expect(saved.note.content).toHaveLength(content.length)
    const reread = (await readNote('大笔记.md')).json<NotePayload>()
    expect(reread.version).toBe(saved.note.version)
    expect(reread.content).toBe(content)
  })
})

describe('百分号编码路径', () => {
  it('解码后的 .. 段在 JSON body 与 query 中都被拒绝', async () => {
    for (const path of [
      '..%2f..%2fetc%2Fpasswd.md',
      '%2e%2e%2fsecret.md',
      '..%2F..%2Fetc%2Fpasswd%2Fsecret.md',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/note',
        headers: auth(),
        payload: { path, content: 'x' },
      })
      expect(res.statusCode).toBe(400)
    }

    // URLSearchParams decodes once, normalizeInput decodes the second layer.
    const query = await app.inject({
      method: 'GET',
      url: '/api/note?path=..%252F..%252Fsecret.md',
      headers: auth(),
    })
    expect(query.statusCode).toBe(400)
  })
})

describe('生产模式错误信息', () => {
  it('未知错误在生产模式只返回「请求失败」，开发模式保留详情', async () => {
    const secret = 'SECRET_INTERNAL_DETAIL_/data/workspace'
    const failing = new FileStore(vault, { seed: false })
    failing.list = async () => {
      throw new Error(secret)
    }
    const prodApp = buildApp(failing, { ...configFor(vault), isProduction: true })
    const devApp = buildApp(failing, configFor(vault))
    try {
      const prodRes = await prodApp.inject({
        method: 'GET',
        url: '/api/tree',
        headers: { authorization: `Bearer ${token}` },
      })
      expect(prodRes.statusCode).toBe(500)
      expect(prodRes.json()).toEqual({ error: 'error', message: '请求失败' })
      expect(prodRes.body).not.toContain(secret)

      const devRes = await devApp.inject({
        method: 'GET',
        url: '/api/tree',
        headers: { authorization: `Bearer ${token}` },
      })
      expect(devRes.statusCode).toBe(500)
      expect(devRes.json<{ message: string }>().message).toContain(secret)
    } finally {
      await prodApp.close()
      await devApp.close()
    }
  })
})

describe('错误状态码', () => {
  it('未知异常走 500，而不是被误判为 400', async () => {
    const failing = {
      list: async () => {
        throw new Error('boom')
      },
    } as unknown as NoteStore
    const failingApp = buildApp(failing, configFor(vault))
    try {
      const res = await failingApp.inject({
        method: 'GET',
        url: '/api/tree',
        headers: { authorization: `Bearer ${token}` },
      })
      expect(res.statusCode).toBe(500)
      expect(res.json()).toEqual({ error: 'error', message: 'boom' })
    } finally {
      await failingApp.close()
    }
  })

  it('Fastify 自带的 4xx 保留原始状态码', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    })
    expect(res.statusCode).toBe(400)
    expect(res.json<{ error: string }>().error).toBeTruthy()
  })
})

describe('回收站可见与恢复', () => {
  it('软删除后树中出现真实 .trash 路径，并可从该路径恢复', async () => {
    await createNote('待恢复.md', 'content')
    const removed = await app.inject({
      method: 'DELETE',
      url: noteUrl('待恢复.md'),
      headers: auth(),
    })
    expect(removed.statusCode).toBe(200)

    const tree = await app.inject({ method: 'GET', url: '/api/tree', headers: auth() })
    const entries = (tree.json() as TreeResponse).entries
    const trashed = entries.find(
      (e) => e.kind === 'note' && e.path.startsWith('.trash/') && e.path.endsWith('-待恢复.md'),
    )
    expect(trashed).toBeTruthy()
    expect(existsSync(join(vault, trashed!.path))).toBe(true)

    const restored = await app.inject({
      method: 'PATCH',
      url: '/api/move',
      headers: auth(),
      payload: { from: trashed!.path, to: '待恢复.md' },
    })
    expect(restored.statusCode).toBe(200)
    expect((await readNote('待恢复.md')).json<NotePayload>().content).toBe('content')
    expect((await readNote(trashed!.path)).statusCode).toBe(404)
  })
})

describe('附件文件名', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

  function uploadWith(name: string | undefined, mime = 'image/png', path = '附件.md') {
    return app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: auth(),
      payload: {
        path,
        content: 'body',
        baseVersion: '',
        assets: [{ name, data: png.toString('base64'), mime }],
      },
    })
  }

  it('使用客户端 name，返回路径与 name 完全一致且可读', async () => {
    const name = '2026-12-03-abc123.png'
    const res = await uploadWith(name, 'image/png', '带图.md')
    expect(res.statusCode).toBe(200)
    const assetPath = res.json<SyncSuccess>().assets[0]!
    expect(assetPath).toBe(`.assets/${name}`)
    expect(existsSync(join(vault, assetPath))).toBe(true)

    const read = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(assetPath)}&token=${encodeURIComponent(token)}`,
    })
    expect(read.statusCode).toBe(200)
    expect(read.rawPayload).toEqual(png)
  })

  it('路径穿越的 name 被拒绝，不会写出仓库', async () => {
    const res = await uploadWith('../x.png')
    expect(res.statusCode).toBe(400)
    expect(existsSync(join(vault, 'x.png'))).toBe(false)
    expect(existsSync(join(vault, '.assets', 'x.png'))).toBe(false)
  })

  it('扩展名与 MIME 不匹配被拒绝；jpeg 的两种扩展名都允许', async () => {
    expect((await uploadWith('x.gif', 'image/png')).statusCode).toBe(400)
    expect((await uploadWith('x.png', 'image/gif')).statusCode).toBe(400)
    expect((await uploadWith('x.jpg', 'image/jpeg', 'jpg笔记.md')).statusCode).toBe(200)
    expect((await uploadWith('x.jpeg', 'image/jpeg', 'jpeg笔记.md')).statusCode).toBe(200)
  })

  it('无 name（或空 name）时仍回退到随机文件名', async () => {
    for (const name of ['', undefined]) {
      const res = await uploadWith(name, 'image/png', `无-name-${name ?? 'missing'}.md`)
      expect(res.statusCode).toBe(200)
      const assetPath = res.json<SyncSuccess>().assets[0]!
      expect(assetPath).toMatch(/^\.assets\/\d+-[0-9a-f]{16}\.png$/)
      expect(existsSync(join(vault, assetPath))).toBe(true)
    }
  })
})

describe('写入失败回滚', () => {
  it('笔记写入失败时清理本次已写入的附件，不留孤儿', async () => {
    // A directory named like a note makes rename(tmp, note) fail with EISDIR
    // after the assets have been written.
    const blocker = await app.inject({
      method: 'POST',
      url: '/api/folder',
      headers: auth(),
      payload: { path: '阻断.md' },
    })
    expect(blocker.statusCode).toBe(200)

    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const res = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: auth(),
      payload: {
        path: '阻断.md',
        content: 'this write must fail',
        baseVersion: '',
        assets: [{ name: 'orphan.png', data: png.toString('base64'), mime: 'image/png' }],
      },
    })
    expect(res.statusCode).toBe(500)

    const assetsDir = join(vault, '.assets')
    expect(existsSync(join(assetsDir, 'orphan.png'))).toBe(false)
    expect(readdirSync(assetsDir)).toHaveLength(0)
    expect(readdirSync(vault).filter((name) => name.endsWith('.tmp'))).toHaveLength(0)
  })
})

describe('回收站自动清理', () => {
  const DAY = 24 * 60 * 60 * 1000
  const oldStamp = String(Date.now() - 60 * DAY)
  const nowStamp = String(Date.now())

  function seedTrash() {
    mkdirSync(join(vault, '.trash'), { recursive: true })
    writeFileSync(join(vault, '.trash', `${oldStamp}-old.md`), 'old')
    writeFileSync(join(vault, '.trash', `${nowStamp}-new.md`), 'new')
    writeFileSync(join(vault, 'keep.md'), 'keep')
  }

  it('超过保留期的文件被删除，未过期的保留，返回删除数量', async () => {
    seedTrash()
    expect(await store.cleanupTrash(30)).toBe(1)
    expect(existsSync(join(vault, '.trash', `${oldStamp}-old.md`))).toBe(false)
    expect(existsSync(join(vault, '.trash', `${nowStamp}-new.md`))).toBe(true)
    expect(existsSync(join(vault, 'keep.md'))).toBe(true)
  })

  it('retentionDays 为 0 时不删除任何文件', async () => {
    seedTrash()
    expect(await store.cleanupTrash(0)).toBe(0)
    expect(existsSync(join(vault, '.trash', `${oldStamp}-old.md`))).toBe(true)
    expect(existsSync(join(vault, '.trash', `${nowStamp}-new.md`))).toBe(true)
  })

  it('文件名没有时间戳前缀时回退到 mtime', async () => {
    mkdirSync(join(vault, '.trash'), { recursive: true })
    const legacy = join(vault, '.trash', 'legacy.md')
    writeFileSync(legacy, 'legacy')
    const oldSec = (Date.now() - 60 * DAY) / 1000
    utimesSync(legacy, oldSec, oldSec)

    expect(await store.cleanupTrash(30)).toBe(1)
    expect(existsSync(legacy)).toBe(false)
  })
})

describe('登录限速与安全头', () => {
  it('10 次失败后登录返回 429', async () => {
    for (let i = 0; i < 10; i++) {
      const bad = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'wrong' } })
      expect(bad.statusCode).toBe(401)
    }
    const blocked = await app.inject({ method: 'POST', url: '/api/login', payload: { password: 'quietnotes' } })
    expect(blocked.statusCode).toBe(429)
  })

  it('响应带安全头', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' })
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toContain("default-src 'self'")
    expect(res.headers['x-frame-options']).toBe('DENY')
  })
})

describe('移动/删除不存在的目标返回 400', () => {
  it('move 来源不存在 -> 400 invalid_request', async () => {
    const res = await app.inject({
      method: 'PATCH', url: '/api/move', headers: auth(),
      payload: { from: '不存在.md', to: 'x.md' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toBe('invalid_request')
  })

  it('delete 目标不存在 -> 400', async () => {
    const res = await app.inject({ method: 'DELETE', url: noteUrl('不存在.md'), headers: auth() })
    expect(res.statusCode).toBe(400)
  })
})

describe('健康探活', () => {
  it('存储 ping 失败时 health 返回 503', async () => {
    const broken = {
      ping: async () => { throw new Error('storage down') },
    } as unknown as NoteStore
    const app2 = buildApp(broken, configFor(vault))
    await app2.ready()
    const res = await app2.inject({ method: 'GET', url: '/api/health' })
    expect(res.statusCode).toBe(503)
    expect(res.json().ok).toBe(false)
    await app2.close()
  })
})

describe('静态缓存头（生产模式）', () => {
  it.skipIf(!existsSync('dist/index.html'))('index.html no-cache，静态资源长缓存', async () => {
    const prodApp = buildApp(new FileStore(vault, { seed: false }), { ...configFor(vault), isProduction: true })
    await prodApp.ready()
    const index = await prodApp.inject({ method: 'GET', url: '/index.html' })
    expect(index.statusCode).toBe(200)
    expect(index.headers['cache-control']).toBe('no-cache')
    const mainJs = readdirSync('dist/assets').find((f) => f.startsWith('index-') && f.endsWith('.js'))
    expect(mainJs).toBeTruthy()
    const gzipped = await prodApp.inject({ method: 'GET', url: `/assets/${mainJs}`, headers: { 'accept-encoding': 'gzip' } })
    expect(gzipped.headers['content-encoding']).toBe('gzip')
    expect(gzipped.headers['cache-control']).toContain('immutable')
    const favicon = await prodApp.inject({ method: 'GET', url: '/favicon.svg' })
    expect(favicon.statusCode).toBe(200)
    expect(favicon.headers['cache-control']).toContain('max-age=')
    await prodApp.close()
  })
})

describe('生产配置', () => {
  it('production 未设置 NOTES_PASSWORD 时拒绝启动', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', VAULT_PATH: vault } as NodeJS.ProcessEnv)).toThrow(/NOTES_PASSWORD/)
  })
  it('开发模式仍允许默认密码', () => {
    const cfg = loadConfig({ VAULT_PATH: vault } as NodeJS.ProcessEnv)
    expect(cfg.password).toBe('quietnotes')
  })
})
