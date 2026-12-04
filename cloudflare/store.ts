/**
 * R2-backed NoteStore for Cloudflare Workers.
 *
 * Uses only Web platform APIs (no node:fs / Buffer). Notes are stored as R2
 * objects keyed by their vault-relative path; folders are zero-byte objects
 * whose key ends with '/'. Assets live under the `.assets/` prefix and are
 * never returned by list(). Soft-deleted notes live under `.trash/`.
 */
import {
  ASSETS_DIR,
  NOTE_EXT,
  TRASH_DIR,
  normalizePath,
  sanitizeName,
  uniquePath,
} from '../shared/paths'
import {
  MAX_ASSET_BYTES,
  MAX_NOTE_BYTES,
  type AssetUpload,
  type CreateRequest,
  type Entry,
  type MoveRequest,
  type NotePayload,
  type NoteStore,
  type SyncConflict,
  type SyncRequest,
  type SyncResponse,
} from '../shared/types'

/** Minimal R2 shapes so this file typechecks without @cloudflare/workers-types. */
export interface CFR2HTTPMetadata {
  contentType?: string
}

export interface CFR2ObjectHead {
  etag: string
  size: number
  uploaded: Date
  httpMetadata?: CFR2HTTPMetadata
  customMetadata?: Record<string, string>
}

export interface CFR2ListedObject extends CFR2ObjectHead {
  key: string
}

export interface CFR2Object extends CFR2ObjectHead {
  text(): Promise<string>
  arrayBuffer(): Promise<ArrayBuffer>
}

/**
 * R2 Workers conditional writes (`onlyIf`) are supported by current R2
 * bindings; a failed put() resolves to null instead of writing. Declared
 * locally so no @cloudflare/workers-types dependency is needed.
 * Docs: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations
 */
export interface CFR2Conditional {
  etagMatches?: string
  etagDoesNotMatch?: string
  uploadedBefore?: Date
  uploadedAfter?: Date
}

export interface CFR2PutOptions {
  onlyIf?: CFR2Conditional
  httpMetadata?: CFR2HTTPMetadata
  customMetadata?: Record<string, string>
}

export interface CFR2Bucket {
  get(key: string): Promise<CFR2Object | null>
  head(key: string): Promise<CFR2ObjectHead | null>
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: CFR2PutOptions,
  ): Promise<CFR2ObjectHead | null>
  delete(key: string | string[]): Promise<void>
  list(options?: {
    prefix?: string
    cursor?: string
    limit?: number
  }): Promise<{ objects: CFR2ListedObject[]; truncated: boolean; cursor?: string }>
}

const encoder = new TextEncoder()
/** R2's delete() accepts at most 1000 keys per call. */
const R2_DELETE_BATCH = 1000

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function hex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** Web Crypto replacement for node:crypto createHash('sha256').digest('hex'). */
async function sha256(content: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(content))
  return hex(new Uint8Array(digest))
}

function versionOf(obj: CFR2ObjectHead): string {
  const custom = obj.customMetadata?.version
  if (custom) return custom
  return obj.etag.replace(/^"|"$/g, '') // ETag can be quoted by S3-compatible stores.
}

function mtimeOf(obj: CFR2ObjectHead): number {
  const custom = Number(obj.customMetadata?.mtime)
  return Number.isFinite(custom) && custom > 0 ? custom : obj.uploaded.getTime()
}

/** Build a folder key from an ALREADY normalized path. Do not normalize here:
 * normalizePath() decodes one layer of percent-encoding, so a second call on
 * a stored key would decode a literal "%2F" in a real file name. The Node
 * store applies the same single-decode rule in safePath(). */
function folderKey(normalized: string): string {
  return `${normalized}/`
}

/** Validate a key read back from R2 without decoding it a second time. */
function storedPath(key: string): string | null {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) return null
  const parts = key.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

/** Hidden paths are internal, except the root .trash: its notes stay visible
 * so the web client can show/restore them after a refresh (same as FileStore). */
function visiblePath(path: string): boolean {
  return path.split('/').every((part, index) =>
    (index === 0 && part === TRASH_DIR) || !part.startsWith('.'),
  )
}

/** Resolve an asset URL/key without percent-decoding: keys are stored with
 * the client's literal name, so a second decode would break names containing '%'. */
function assetKey(name: string): string {
  const parts = name.split('/')
  if (parts[0] === ASSETS_DIR) {
    if (parts.length !== 2) throw new Error('资产路径无效')
    return `${ASSETS_DIR}/${parts[1]}`
  }
  if (parts.length !== 1) throw new Error('资产名不能包含路径')
  return `${ASSETS_DIR}/${parts[0]}`
}

/** Strict pure-file-name check; used for client-supplied asset names. */
function validAssetName(name: string): boolean {
  if (name.length < 1 || name.length > 120) return false
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false
  if (/[\u0000-\u001f\u007f]/.test(name)) return false
  return name.lastIndexOf('.') > 0
}

/** Mirror server/store.ts: normalize exactly once, then check the extension
 * directly instead of calling isNotePath() (which would decode a second time). */
function assertNotePath(path: string): string {
  const normalized = normalizePath(path)
  if (!normalized.toLowerCase().endsWith(NOTE_EXT)) {
    throw new Error('笔记路径必须以 .md 结尾')
  }
  return normalized
}

/** atob -> Uint8Array (no Buffer in Workers). */
function decodeBase64(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

// MIME allowlist; jpeg accepts both .jpg and .jpeg extensions.
const MIME_EXT: Record<string, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export class R2Store implements NoteStore {
  constructor(private readonly bucket: CFR2Bucket) {}

  /** delete() is capped at 1000 keys per call: chunk explicitly. */
  private async deleteKeys(keys: string[]): Promise<void> {
    const batches = Math.ceil(keys.length / R2_DELETE_BATCH)
    for (let batch = 0; batch < batches; batch++) {
      const slice = keys.slice(batch * R2_DELETE_BATCH, (batch + 1) * R2_DELETE_BATCH)
      try {
        await this.bucket.delete(slice)
      } catch (err) {
        throw new Error(
          `批量删除失败（第 ${batch + 1}/${batches} 批，${slice.length} 个 key）：${errorText(err)}`,
        )
      }
    }
  }

  /** Best-effort rollback of objects copied before a failure. */
  private async rollback(copied: string[], cause: unknown): Promise<never> {
    let rollbackError: unknown
    try {
      await this.deleteKeys(copied)
    } catch (err) {
      rollbackError = err
    }
    const detail = rollbackError
      ? `；回滚已复制对象失败：${errorText(rollbackError)}`
      : `；已回滚 ${copied.length} 个已复制对象`
    throw new Error(`操作失败：${errorText(cause)}${detail}`)
  }

  /** Copy every listed object to its target before the caller deletes sources. */
  private async copyObjects(
    keys: string[],
    targetOf: (key: string) => string,
  ): Promise<string[]> {
    const copied: string[] = []
    try {
      for (const key of keys) {
        const target = targetOf(key)
        if (await this.bucket.head(target)) throw new Error(`目标已存在：${target}`)
        const body = await this.bucket.get(key)
        if (!body) throw new Error(`来源对象不存在：${key}`)
        await this.bucket.put(target, await body.arrayBuffer(), {
          httpMetadata: body.httpMetadata,
          customMetadata: body.customMetadata,
        })
        copied.push(target)
      }
      return copied
    } catch (err) {
      await this.rollback(copied, err)
      throw err // unreachable; rollback always throws
    }
  }

  private async listAll(prefix = ''): Promise<CFR2ListedObject[]> {
    const objects: CFR2ListedObject[] = []
    let cursor: string | undefined
    do {
      const page = await this.bucket.list({ prefix, cursor, limit: 1000 })
      objects.push(...page.objects)
      const next = page.truncated ? page.cursor : undefined
      if (!next || next === cursor) break
      cursor = next
    } while (cursor)
    return objects
  }

  private async putEmpty(key: string, mtime: number): Promise<void> {
    if (await this.bucket.head(key)) return
    await this.bucket.put(key, '', { customMetadata: { mtime: String(mtime) } })
  }

  /** Ensure ancestors exist so the sidebar can show folders for nested notes.
   * `path` must already be normalized by the API boundary (single decode). */
  private async ensureParents(normalized: string): Promise<void> {
    const parts = normalized.split('/')
    let prefix = ''
    const pending: Promise<void>[] = []
    for (const part of parts.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part
      pending.push(this.putEmpty(`${prefix}/`, Date.now()))
    }
    await Promise.all(pending)
  }

  private async conflict(path: string): Promise<SyncConflict> {
    const current = await this.bucket.get(path)
    return {
      error: 'conflict',
      current: current
        ? {
            path,
            content: await current.text(),
            version: versionOf(current),
            mtime: mtimeOf(current),
          }
        : { path, content: '', version: '', mtime: 0 },
    }
  }

  async list(): Promise<Entry[]> {
    const objects = await this.listAll()
    const entries: Entry[] = []
    for (const obj of objects) {
      const key = obj.key
      // Assets are always internal; .trash is the sole hidden-path exception.
      if (key === ASSETS_DIR || key.startsWith(`${ASSETS_DIR}/`)) continue

      if (key.endsWith('/')) {
        // Keys already come from our own normalized writes; validate without
        // decoding again (see storedPath / server safePath).
        const path = storedPath(key.slice(0, -1))
        if (!path || !visiblePath(path)) continue
        entries.push({ path, kind: 'folder', version: '', mtime: mtimeOf(obj), size: 0 })
        continue
      }

      const path = storedPath(key)
      if (!path || !visiblePath(path) || !path.toLowerCase().endsWith(NOTE_EXT)) continue
      entries.push({
        path,
        kind: 'note',
        version: versionOf(obj),
        mtime: mtimeOf(obj),
        size: obj.size,
      })
    }
    entries.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
    return entries
  }

  async read(path: string): Promise<NotePayload | null> {
    const key = assertNotePath(path)
    const obj = await this.bucket.get(key)
    if (!obj) return null
    return {
      path: key,
      content: await obj.text(),
      version: versionOf(obj),
      mtime: mtimeOf(obj),
    }
  }

  async write(req: SyncRequest): Promise<SyncResponse> {
    const path = assertNotePath(req.path)
    if (typeof req.content !== 'string') throw new Error('笔记内容必须是字符串')
    const bytes = encoder.encode(req.content)
    if (bytes.byteLength > MAX_NOTE_BYTES) throw new Error('笔记内容过大')
    const version = await sha256(req.content) // SHA-256 of content, same as the Node store.

    const current = await this.bucket.head(path)
    const baseVersion = req.baseVersion || ''
    if (baseVersion) {
      // Optimistic concurrency: compare baseVersion with the stored
      // customMetadata.version (ETag as fallback).
      if (!current || versionOf(current) !== baseVersion) return this.conflict(path)
    } else if (current) {
      // Empty baseVersion means "create only" — never overwrite a note.
      return this.conflict(path)
    }

    await this.ensureParents(path)
    const mtime = Date.now() // SyncRequest has no mtime; the server uses file mtime.
    // Atomic compare-and-swap: R2 evaluates onlyIf at commit time. A write by
    // another request between the head() above and this put() makes put()
    // resolve to null instead of silently overwriting (no TOCTOU window).
    // baseVersion is a SHA-256 customMetadata value, not the R2 ETag, so we
    // compare baseVersion in JS and pass the observed ETag as the precondition.
    const written = await this.bucket.put(path, bytes, {
      onlyIf: baseVersion
        ? { etagMatches: current!.etag }
        : { etagDoesNotMatch: '*' }, // create-only: fail if key now exists
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
      customMetadata: { version, mtime: String(mtime) },
    })
    if (!written) return this.conflict(path) // lost the race; report current state

    const assets: string[] = []
    for (const asset of req.assets ?? []) assets.push(await this.putAsset(asset))
    return { note: { path, content: req.content, version, mtime }, assets }
  }

  async create(req: CreateRequest): Promise<Entry> {
    const path = assertNotePath(req.path)
    const existing = new Set((await this.list()).map((entry) => entry.path))
    const finalPath = uniquePath(path, existing)
    const result = await this.write({ path: finalPath, content: req.content ?? '', baseVersion: '' })
    if ('error' in result) throw new Error('创建笔记失败：目标已存在')
    const bytes = encoder.encode(result.note.content)
    return {
      path: finalPath,
      kind: 'note',
      version: result.note.version,
      mtime: result.note.mtime,
      size: bytes.byteLength,
    }
  }

  async mkdir(path: string): Promise<Entry> {
    const normalized = normalizePath(path)
    if (await this.bucket.head(normalized)) throw new Error('目标路径不是文件夹')
    const key = folderKey(normalized)
    const existing = await this.bucket.head(key)
    const mtime = existing ? mtimeOf(existing) : Date.now()
    await this.ensureParents(normalized)
    await this.putEmpty(key, mtime)
    return { path: normalized, kind: 'folder', version: '', mtime, size: 0 }
  }

  /** R2 has no atomic/native move: list every key first, copy all of them,
   * then delete the sources in chunks. A failed copy rolls back its copies. */
  async move(req: MoveRequest): Promise<void> {
    const from = normalizePath(req.from) // normalize once at the API boundary
    const to = normalizePath(req.to)
    if (from === to) return
    if (to.startsWith(`${from}/`)) throw new Error('不能把文件夹移动到自身内部')
    if ((await this.bucket.head(to)) || (await this.bucket.head(folderKey(to)))) {
      throw new Error('目标已存在')
    }

    const isFolder = !!(await this.bucket.head(folderKey(from)))
    // listAll follows cursors: the full key set is known before any copy.
    const sourceKeys = isFolder
      ? (await this.listAll(`${from}/`)).map((obj) => obj.key)
      : [from]
    if (!isFolder && !(await this.bucket.head(from))) throw new Error('来源不存在')

    const copied = await this.copyObjects(sourceKeys, (key) => `${to}${key.slice(from.length)}`)
    try {
      await this.ensureParents(to)
    } catch (err) {
      throw new Error(`已复制 ${copied.length} 个对象到 ${to}，但创建父目录失败：${errorText(err)}`)
    }
    try {
      await this.deleteKeys(sourceKeys)
    } catch (err) {
      throw new Error(
        `已复制 ${copied.length} 个对象到 ${to}，但删除来源失败（来源可能仍存在）：${errorText(err)}`,
      )
    }
  }

  /** purge=false moves objects into .trash/; purge=true deletes them outright. */
  async remove(path: string, purge: boolean): Promise<void> {
    const target = normalizePath(path)
    if (target === TRASH_DIR || target.startsWith(`${TRASH_DIR}/`)) {
      if (!purge) throw new Error('不能把回收站自身移入回收站')
    }
    const isFolder = !!(await this.bucket.head(folderKey(target)))
    const keys = isFolder
      ? (await this.listAll(`${target}/`)).map((obj) => obj.key)
      : [target]
    if (!isFolder && !(await this.bucket.head(target))) throw new Error('目标不存在')

    if (purge) {
      await this.deleteKeys(keys) // chunked at 1000 keys per delete call
      return
    }

    // FileStore creates the .trash directory; keep its folder marker so list()
    // matches the Node backend's tree output.
    await this.putEmpty(folderKey(TRASH_DIR), Date.now())

    // Same trash naming as the filesystem store: .trash/<stamp>-<name>
    const name = sanitizeName(target.split('/').pop() ?? '') || '未命名'
    const stamp = Date.now()
    let dest = `${TRASH_DIR}/${stamp}-${name}`
    for (let i = 2; i < 10000; i++) {
      if (!(await this.bucket.head(dest)) && !(await this.bucket.head(folderKey(dest)))) break
      dest = `${TRASH_DIR}/${stamp}-${i}-${name}`
    }
    // Copy every object into trash first; a failure rolls the copies back.
    const copied = await this.copyObjects(keys, (key) => `${dest}${key.slice(target.length)}`)
    try {
      await this.deleteKeys(keys)
    } catch (err) {
      // Keep the trash copies: deleting the source failed but no data is lost.
      throw new Error(
        `已复制 ${copied.length} 个对象到回收站 ${dest}，但删除来源失败：${errorText(err)}`,
      )
    }
  }

  async putAsset(asset: AssetUpload): Promise<string> {
    if (!asset || typeof asset.data !== 'string') throw new Error('附件数据无效')
    const mime = String(asset.mime ?? '').toLowerCase()
    const allowedExt = MIME_EXT[mime]
    if (!allowedExt) throw new Error('不支持的附件类型')

    // Canonical base64 check, like the filesystem store's Buffer round-trip.
    // Buffer.from(x, 'base64') also accepts base64url, so translate -/_ and
    // restore padding before atob(); then compare the canonical encoding.
    const clean = asset.data.replace(/\s/g, '')
    const urlSafe = clean.replace(/-/g, '+').replace(/_/g, '/')
    const padded = urlSafe + '='.repeat((4 - (urlSafe.length % 4)) % 4)
    let bytes: Uint8Array
    try {
      bytes = decodeBase64(padded)
    } catch {
      throw new Error('附件数据不是合法的 base64')
    }
    const canonical = encodeBase64(bytes).replace(/=+$/, '')
    const provided = urlSafe.replace(/=+$/, '')
    if (canonical !== provided) throw new Error('附件数据不是合法的 base64')
    if (bytes.length === 0) throw new Error('附件内容为空')
    if (bytes.length > MAX_ASSET_BYTES) throw new Error('附件超过 8MB 限制')

    // Honor the client's name so its in-note placeholder path resolves
    // directly. Invalid names are an error (see validAssetName); a missing
    // name falls back to the Node-compatible <timestamp>-<random>.<ext> form.
    const name = typeof asset.name === 'string' ? asset.name : ''
    let key: string
    if (!name) {
      key = `${ASSETS_DIR}/${Date.now()}-${randomHex(8)}.${allowedExt[0]}`
    } else {
      if (!validAssetName(name)) throw new Error('附件名非法：必须是 1–120 字符的纯文件名')
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
      if (!allowedExt.includes(ext)) throw new Error(`附件扩展名与 MIME 不匹配：${mime}`)
      key = `${ASSETS_DIR}/${name}` // overwrites an existing object of the same name
    }
    await this.bucket.put(key, bytes, {
      httpMetadata: { contentType: mime },
      customMetadata: { mime, mtime: String(Date.now()) },
    })
    return key // vault-relative URL, e.g. ".assets/xxx.png"
  }

  async readAsset(name: string): Promise<{ data: Uint8Array; mime: string } | null> {
    const obj = await this.bucket.get(assetKey(name))
    if (!obj) return null
    return {
      data: new Uint8Array(await obj.arrayBuffer()),
      mime: obj.httpMetadata?.contentType || obj.customMetadata?.mime || 'application/octet-stream',
    }
  }
}
