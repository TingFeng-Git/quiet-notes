/** Filesystem implementation of the shared NoteStore contract. */
import { mkdirSync, promises as fs, realpathSync, type Dirent, type Stats } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { isAssetPath } from '../shared/assets'
import { invalid } from '../shared/errors'
import {
  ASSETS_DIR,
  TRASH_DIR,
  normalizePath,
  sanitizeName,
  uniquePath,
} from '../shared/paths'
import {
  MAX_ASSET_BYTES,
  MAX_NOTE_BYTES,
  type AssetInfo,
  type AssetUpload,
  type CreateRequest,
  type Entry,
  type MoveRequest,
  type NotePayload,
  type NoteStore,
  type SyncRequest,
  type SyncResponse,
} from '../shared/types'

const NOTE_EXT = '.md'

const ASSET_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
}

const SEED_CONTENT = `# 开始使用

欢迎使用 Quiet Notes —— 一个安静、本地优先的 Markdown 笔记应用。

## 编辑与保存
点击左侧笔记即可阅读，进入编辑模式后直接修改内容。每次保存都会计算内容的 SHA-256 版本号，只有基于最新版本编辑才能写回，避免误覆盖。

## 搜索
使用顶部的搜索框输入关键词，可在所有笔记标题和正文中快速查找。

## 多端同步
在手机、平板与电脑上连接同一个仓库地址并使用同一密码登录，就能看到同一份笔记。附件会统一存放在 \`.assets\` 目录中。

## 冲突处理
如果两台设备同时修改了同一篇笔记，后保存的一方会收到「冲突」提示：请先查看对方的最新内容，再决定合并或重新编辑后保存。删除的笔记会移入 \`.trash\`，可在需要时找回。
`

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === code
}

function isInside(target: string, root: string): boolean {
  return target === root || target.startsWith(root + sep)
}

function normalizeForStore(input: string): string {
  try {
    return normalizePath(input)
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : '路径不合法')
  }
}

function assertNotePath(path: string): string {
  const normalized = normalizeForStore(path)
  if (!normalized.toLowerCase().endsWith(NOTE_EXT)) {
    throw invalid('笔记路径必须以 .md 结尾')
  }
  return normalized
}

interface PreparedAsset {
  rel: string
  data: Buffer
}

export interface FileStoreOptions {
  /** Seed a starter note when the vault is completely empty. Default: true. */
  seed?: boolean
}

export class FileStore implements NoteStore {
  private readonly root: string
  private readonly realRoot: string
  private readonly ready: Promise<void>
  /** Per-path async mutex. Sorted key acquisition avoids deadlocks. */
  private readonly locks = new Map<string, Promise<void>>()
  /** path -> {mtime,size,version}; lets list() avoid re-reading unchanged files. */
  private readonly hashCache = new Map<string, { mtime: number; size: number; version: string }>()

  constructor(vaultPath: string, options: FileStoreOptions = {}) {
    this.root = resolve(vaultPath)
    mkdirSync(this.root, { recursive: true })
    this.realRoot = realpathSync(this.root)
    this.ready = options.seed === false ? Promise.resolve() : this.seed()
  }

  /** Serialize path-mutating operations. All callers acquire keys in sorted order. */
  private async withLocks<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    const held: Array<{ key: string; chain: Promise<void> }> = []
    const releases: Array<() => void> = []
    try {
      for (const key of [...new Set(keys)].sort()) {
        const previous = this.locks.get(key) ?? Promise.resolve()
        let release!: () => void
        const gate = new Promise<void>((r) => {
          release = r
        })
        const chain = previous.then(
          () => gate,
          () => gate,
        )
        this.locks.set(key, chain)
        held.push({ key, chain })
        await previous.catch(() => {})
        releases.push(release)
      }
      return await fn()
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) releases[i]!()
      for (const { key, chain } of held) {
        if (this.locks.get(key) === chain) this.locks.delete(key)
      }
    }
  }

  /** Resolve an already-normalized relative path, rejecting escaping symlinks.
   * Callers normalize external input via shared normalizePath (which decodes),
   * so decoding must not be repeated here. */
  private async safePath(rel: string): Promise<string> {
    if (typeof rel !== 'string' || !rel) throw invalid('路径不能为空')
    const normalized = rel
    if (
      normalized.split('/').some((part) => !part || part === '.' || part === '..' || part.includes('\0'))
    ) {
      throw invalid('非法路径')
    }
    let current = this.realRoot
    for (const part of normalized.split('/')) {
      const next = join(current, part)
      let st: Stats
      try {
        st = await fs.lstat(next)
      } catch (err) {
        if (isErrno(err, 'ENOENT')) {
          current = next
          continue
        }
        throw err
      }
      if (st.isSymbolicLink()) {
        const real = await fs.realpath(next)
        if (!isInside(real, this.realRoot)) throw invalid('路径越界：不允许符号链接指向仓库外部')
        current = real
      } else {
        current = next
      }
    }
    if (!isInside(current, this.realRoot)) throw invalid('路径越界')
    return current
  }

  private async seed(): Promise<void> {
    const names = await fs.readdir(this.realRoot)
    if (names.length > 0) return
    const abs = join(this.realRoot, '开始使用.md')
    await fs.writeFile(abs, SEED_CONTENT, 'utf8')
  }

  private async versionAt(abs: string, rel?: string): Promise<string | null> {
    try {
      const st = await fs.stat(abs)
      if (!st.isFile()) return null
      if (rel) {
        const hit = this.hashCache.get(rel)
        if (hit && hit.mtime === Math.floor(st.mtimeMs) && hit.size === st.size) return hit.version
      }
      const data = await fs.readFile(abs)
      const version = sha256(data)
      if (rel) this.hashCache.set(rel, { mtime: Math.floor(st.mtimeMs), size: data.length, version })
      return version
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return null
      throw err
    }
  }

  private invalidateHashCache(prefix?: string): void {
    if (!prefix) { this.hashCache.clear(); return }
    for (const key of [...this.hashCache.keys()]) {
      if (key === prefix || key.startsWith(`${prefix}/`)) this.hashCache.delete(key)
    }
  }

  async list(): Promise<Entry[]> {
    await this.ready
    const entries: Entry[] = []

    const walk = async (relDir: string): Promise<void> => {
      const absDir = relDir ? await this.safePath(relDir) : this.realRoot
      const dirents = await fs.readdir(absDir, { withFileTypes: true })
      for (const dirent of dirents) {
        // Hidden directories are internal, except the root .trash: its notes
        // must remain visible after a refresh so they can be restored.
        if (dirent.name.startsWith('.') && !(relDir === '' && dirent.name === TRASH_DIR)) {
          continue
        }
        const rel = relDir ? `${relDir}/${dirent.name}` : dirent.name
        if (dirent.isDirectory()) {
          const childStat = await fs.stat(join(absDir, dirent.name))
          entries.push({
            path: rel,
            kind: 'folder',
            version: '',
            mtime: Math.floor(childStat.mtimeMs),
            size: 0,
          })
          await walk(rel)
        } else if (dirent.isFile() && dirent.name.toLowerCase().endsWith(NOTE_EXT)) {
          const abs = await this.safePath(rel)
          const childStat = await fs.stat(abs)
          const mtime = Math.floor(childStat.mtimeMs)
          const hit = this.hashCache.get(rel)
          let version: string
          if (hit && hit.mtime === mtime && hit.size === childStat.size) {
            version = hit.version
          } else {
            const data = await fs.readFile(abs)
            version = sha256(data)
            this.hashCache.set(rel, { mtime, size: data.length, version })
          }
          entries.push({
            path: rel,
            kind: 'note',
            version,
            mtime,
            size: childStat.size,
          })
        }
        // Symlinks are deliberately skipped: they are not note entries.
      }
    }

    await walk('')
    entries.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
    return entries
  }

  async read(path: string): Promise<NotePayload | null> {
    await this.ready
    return this.readNormalized(assertNotePath(path))
  }

  /** For already-normalized internal paths (no second decode). */
  private async readNormalized(path: string): Promise<NotePayload | null> {
    const abs = await this.safePath(path)
    let data: Buffer
    try {
      data = await fs.readFile(abs)
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return null
      throw err
    }
    const st = await fs.stat(abs)
    if (!st.isFile()) return null
    const version = sha256(data)
    this.hashCache.set(path, { mtime: Math.floor(st.mtimeMs), size: data.length, version })
    return {
      path,
      content: data.toString('utf8'),
      version,
      mtime: Math.floor(st.mtimeMs),
    }
  }

  async write(req: SyncRequest): Promise<SyncResponse> {
    await this.ready
    const path = assertNotePath(req.path)
    return this.withLocks([path], () => this.writeLocked(path, req))
  }

  /** Caller holds the lock for `path`; path is already normalized. */
  private async writeLocked(path: string, req: SyncRequest): Promise<SyncResponse> {
    if (typeof req.content !== 'string') throw invalid('笔记内容必须是字符串')
    const data = Buffer.from(req.content, 'utf8')
    if (data.length > MAX_NOTE_BYTES) throw invalid('笔记内容过大')

    const abs = await this.safePath(path)
    const currentVersion = await this.versionAt(abs, path)
    const baseVersion = req.baseVersion || ''

    if (baseVersion) {
      if (currentVersion !== baseVersion) {
        const current = (await this.readNormalized(path)) ?? {
          path,
          content: '',
          version: '',
          mtime: 0,
        }
        return { error: 'conflict', current }
      }
    } else if (currentVersion !== null) {
      // No baseVersion means "create only" — never overwrite an existing note.
      const current = (await this.readNormalized(path))!
      return { error: 'conflict', current }
    }

    // Validate and decode every attachment before touching the note file.
    const prepared = (req.assets ?? []).map((asset) => this.prepareAsset(asset))
    const assets: string[] = []
    const writtenAssets: string[] = []
    let tmp: string | undefined
    let st: Stats
    try {
      for (const asset of prepared) {
        const rel = await this.writeAsset(asset)
        assets.push(rel)
        writtenAssets.push(rel)
      }

      await fs.mkdir(dirname(abs), { recursive: true })
      tmp = join(
        dirname(abs),
        `.${basename(abs)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
      )
      await fs.writeFile(tmp, data)
      await fs.rename(tmp, abs)
      tmp = undefined
      st = await fs.stat(abs)
      this.hashCache.set(path, { mtime: Math.floor(st.mtimeMs), size: data.length, version: sha256(data) })
    } catch (err) {
      // Best-effort rollback: a failed note write must not leave orphan assets.
      if (tmp) {
        try {
          await fs.rm(tmp, { force: true })
        } catch {
          // ignore
        }
      }
      await this.cleanupAssets(writtenAssets)
      throw err
    }

    return {
      note: {
        path,
        content: req.content,
        version: sha256(data),
        mtime: Math.floor(st.mtimeMs),
      },
      assets,
    }
  }

  private async cleanupAssets(rels: string[]): Promise<void> {
    for (const rel of rels) {
      try {
        await fs.rm(await this.safePath(rel), { force: true })
      } catch {
        // best effort only
      }
    }
  }

  async create(req: CreateRequest): Promise<Entry> {
    await this.ready
    const path = assertNotePath(req.path)
    return this.withLocks([path], async () => {
      // The uniquePath check must be inside the lock.
      const existing = new Set((await this.list()).map((entry) => entry.path))
      const finalPath = uniquePath(path, existing)
      const result = await this.writeLocked(finalPath, {
        path: finalPath,
        content: req.content ?? '',
        baseVersion: '',
      })
      if ('error' in result) throw invalid('创建笔记失败：目标已存在')
      const payload = (await this.readNormalized(finalPath))!
      return {
        path: finalPath,
        kind: 'note',
        version: payload.version,
        mtime: payload.mtime,
        size: Buffer.byteLength(payload.content, 'utf8'),
      }
    })
  }

  async mkdir(path: string): Promise<Entry> {
    await this.ready
    const normalized = normalizeForStore(path)
    const abs = await this.safePath(normalized)
    const existing = await fs.stat(abs).catch((err: unknown) => {
      if (isErrno(err, 'ENOENT')) return null
      throw err
    })
    if (existing && !existing.isDirectory()) throw invalid('目标路径不是文件夹')
    await fs.mkdir(abs, { recursive: true })
    const st = await fs.stat(abs)
    return {
      path: normalized,
      kind: 'folder',
      version: '',
      mtime: Math.floor(st.mtimeMs),
      size: 0,
    }
  }

  async move(req: MoveRequest): Promise<void> {
    await this.ready
    const from = normalizeForStore(req.from)
    const to = normalizeForStore(req.to)
    return this.withLocks([from, to], async () => {
      if (from === to) return
      if (to.startsWith(from + '/')) throw invalid('不能把文件夹移动到自身子目录中')

      const fromAbs = await this.safePath(from)
      const toAbs = await this.safePath(to)
      await fs.stat(fromAbs).catch((err: unknown) => {
        if (isErrno(err, 'ENOENT')) throw invalid('来源不存在')
        throw err
      })
      await fs.mkdir(dirname(toAbs), { recursive: true })
      const occupied = await fs.lstat(toAbs).catch((err: unknown) => {
        if (isErrno(err, 'ENOENT')) return false
        throw err
      })
      if (occupied) throw invalid('目标路径已存在')
      await fs.rename(fromAbs, toAbs)
      this.invalidateHashCache(from)
    })
  }

  async remove(path: string, purge: boolean): Promise<void> {
    await this.ready
    const normalized = normalizeForStore(path)
    return this.withLocks([normalized, TRASH_DIR], async () => {
      if (normalized === TRASH_DIR || normalized.startsWith(TRASH_DIR + '/')) {
        if (!purge) throw invalid('不能把回收站自身移入回收站')
      }
      const abs = await this.safePath(normalized)
      await fs.lstat(abs).catch((err: unknown) => {
        if (isErrno(err, 'ENOENT')) throw invalid('目标不存在')
        throw err
      })

      if (purge) {
        await fs.rm(abs, { recursive: true, force: true })
        this.invalidateHashCache(normalized)
        return
      }

      const trashAbs = await this.safePath(TRASH_DIR)
      await fs.mkdir(trashAbs, { recursive: true })
      const name = sanitizeName(normalized.split('/').pop() ?? '') || '未命名'
      const stamp = Date.now()
      let destRel = `${TRASH_DIR}/${stamp}-${name}`
      let destAbs = await this.safePath(destRel)
      for (let i = 2; i < 10000; i++) {
        const occupied = await fs.lstat(destAbs).catch((err: unknown) => {
          if (isErrno(err, 'ENOENT')) return false
          throw err
        })
        if (!occupied) break
        destRel = `${TRASH_DIR}/${stamp}-${i}-${name}`
        destAbs = await this.safePath(destRel)
      }
      await fs.rename(abs, destAbs)
      this.invalidateHashCache(normalized)
    })
  }

  async ping(): Promise<void> {
    const st = await fs.stat(this.realRoot)
    if (!st.isDirectory()) throw new Error('vault root is not a directory')
  }

  /** The timestamp stamped onto a trashed item's filename, or null when absent. */
  private trashDeletionTime(name: string): number | null {
    const match = /^(\d{10,})-/.exec(name)
    if (!match) return null
    const value = Number(match[1])
    return Number.isSafeInteger(value) ? value : null
  }

  /** Permanently remove trashed files older than the retention window.
   * Returns the number of files deleted; <= 0 disables automatic cleanup. */
  async cleanupTrash(retentionDays: number): Promise<number> {
    if (retentionDays <= 0) return 0
    await this.ready
    return this.withLocks([TRASH_DIR], async () => {
      const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
      let removed = 0

      const walk = async (relDir: string): Promise<void> => {
        const absDir = await this.safePath(relDir)
        let dirents: Dirent[]
        try {
          dirents = await fs.readdir(absDir, { withFileTypes: true })
        } catch (err) {
          if (isErrno(err, 'ENOENT')) return
          throw err
        }
        for (const dirent of dirents) {
          const rel = `${relDir}/${dirent.name}`
          if (dirent.isDirectory()) {
            await walk(rel)
          } else if (dirent.isFile()) {
            const abs = await this.safePath(rel)
            const deletedAt = this.trashDeletionTime(dirent.name)
            const ageTime = deletedAt ?? (await fs.stat(abs)).mtimeMs
            if (ageTime < cutoff) {
              await fs.rm(abs, { force: true })
              this.hashCache.delete(rel)
              removed++
            }
          }
          // Symlinks are skipped: never follow them outside the trash.
        }
      }

      await walk(TRASH_DIR)
      return removed
    })
  }

  private randomAssetRel(ext: string): string {
    return `${ASSETS_DIR}/${Date.now()}-${randomBytes(8).toString('hex')}.${ext}`
  }

  /** Pure validation/encoding — no filesystem writes. Client-supplied names
   * are kept verbatim so the URL in the note body matches the stored path. */
  private prepareAsset(asset: AssetUpload): PreparedAsset {
    if (!asset || typeof asset.data !== 'string') throw invalid('附件数据无效')
    const mime = String(asset.mime ?? '').toLowerCase()
    const ext = ASSET_EXT[mime]
    if (!ext) throw invalid('不支持的附件类型')

    const clean = asset.data.replace(/\s/g, '')
    const data = Buffer.from(clean, 'base64')
    const canonical = data.toString('base64').replace(/=+$/, '')
    const provided = clean.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
    if (canonical !== provided) throw invalid('附件数据不是合法的 base64')
    if (data.length === 0) throw invalid('附件内容为空')
    if (data.length > MAX_ASSET_BYTES) throw invalid('附件超过 8MB 限制')

    const name = asset.name
    let rel: string
    if (typeof name === 'string' && name.trim() && name.length <= 120) {
      // Path separators, ".." and control characters are always rejected —
      // these are attacks, not merely unusable names.
      if (/[\\/]/.test(name) || name.includes('..') || /[\u0000-\u001f\u007f]/.test(name)) {
        throw invalid('附件文件名不合法')
      }
      const allowedExts = Object.entries(MIME_BY_EXT)
        .filter(([, value]) => value === mime)
        .map(([key]) => key.slice(1))
      if (!allowedExts.includes(extname(name).slice(1).toLowerCase())) {
        throw invalid('附件扩展名与 MIME 类型不匹配')
      }
      rel = `${ASSETS_DIR}/${name}`
    } else {
      // Empty or otherwise unusable names fall back to a safe random name.
      rel = this.randomAssetRel(ext)
    }

    return { rel, data }
  }

  private async writeAsset(prepared: PreparedAsset): Promise<string> {
    const abs = await this.safePath(prepared.rel)
    await fs.mkdir(dirname(abs), { recursive: true })
    await fs.writeFile(abs, prepared.data)
    return prepared.rel
  }

  async putAsset(asset: AssetUpload): Promise<string> {
    await this.ready
    return this.writeAsset(this.prepareAsset(asset))
  }

  async readAsset(name: string): Promise<{ data: Uint8Array; mime: string } | null> {
    await this.ready
    const parts = normalizeForStore(name).split('/')
    const rel = parts[0] === ASSETS_DIR ? parts.join('/') : `${ASSETS_DIR}/${parts.join('/')}`
    if (parts.length > (parts[0] === ASSETS_DIR ? 2 : 1)) return null

    const abs = await this.safePath(rel)
    let data: Buffer
    try {
      data = await fs.readFile(abs)
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return null
      throw err
    }
    const mime = MIME_BY_EXT[extname(abs).toLowerCase()] ?? 'application/octet-stream'
    return { data: new Uint8Array(data), mime }
  }

  /** Regular files directly under `.assets/`; a missing directory means none. */
  async listAssets(): Promise<AssetInfo[]> {
    await this.ready
    const dir = await this.safePath(ASSETS_DIR)
    let dirents: Dirent[]
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true })
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return []
      throw err
    }
    const assets: AssetInfo[] = []
    for (const dirent of dirents) {
      // Directories and symlinks are not assets.
      if (!dirent.isFile()) continue
      const rel = `${ASSETS_DIR}/${dirent.name}`
      if (!isAssetPath(rel)) continue
      const st = await fs.stat(await this.safePath(rel))
      assets.push({ path: rel, size: st.size, mtime: Math.floor(st.mtimeMs) })
    }
    return assets
  }

  async deleteAssets(paths: string[]): Promise<void> {
    await this.ready
    // Validate the whole batch before deleting anything, so an invalid path
    // cannot leave a partially applied request.
    for (const path of paths) {
      if (!isAssetPath(path)) throw invalid('资产路径无效')
    }
    for (const path of paths) {
      // force:true treats an already missing file as deleted.
      await fs.rm(await this.safePath(path), { force: true })
    }
  }
}
