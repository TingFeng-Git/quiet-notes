/**
 * Qiniu Kodo backend for Cloudflare Workers.
 *
 * Object CRUD and listing go through Kodo's AWS S3-compatible API (path-style
 * + SigV4), which avoids binding a download domain and avoids upload tokens:
 *   https://s3.<region>.qiniucs.com/<s3-space>/<key>
 * Bulk move/delete go through Qiniu's native batch API so a folder operation
 * stays within Workers' subrequest budget (1000 keys per request):
 *   POST https://rs.qiniuapi.com/batch
 *
 * Storage layout matches the R2 and filesystem backends: notes are `.md`
 * keys, folders are zero-byte keys ending in '/', assets live under
 * `.assets/`, soft-deleted notes under `.trash/`.
 *
 * Version tokens are the S3 ETag. Reads, listing and conflict checks all use
 * the same value, so a version read from the tree is valid as `baseVersion`.
 * Qiniu does not implement conditional writes, so the compare-and-set below
 * has the same small race window as the Node filesystem store.
 */
import { isAssetPath } from '../../shared/assets'
import { invalid } from '../../shared/errors'
import {
  ASSETS_DIR,
  NOTE_EXT,
  TRASH_DIR,
  normalizePath,
  sanitizeName,
  uniquePath,
} from '../../shared/paths'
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
  type SyncConflict,
  type SyncRequest,
  type SyncResponse,
} from '../../shared/types'
import { s3Request, type S3Config } from './sigv4'

const encoder = new TextEncoder()
const R2_FOLDER_CT = 'application/x-directory'
/** Qiniu's simple upload is capped at 4 MB; larger objects use multipart. */
const MULTIPART_THRESHOLD = 4 * 1024 * 1024
const MULTIPART_PART = 4 * 1024 * 1024
const BATCH_LIMIT = 1000
const QBOX_BATCH_URL = 'https://rs.qiniuapi.com/batch'

export interface QiniuCredentials {
  accessKey: string
  secretKey: string
  /** Bucket name used by the native batch API. */
  bucket: string
  /** Override for local tests; defaults to Qiniu's management endpoint. */
  batchEndpoint?: string
}

interface ObjectMeta {
  etag: string
  size: number
  mtime: number
}

interface ObjectBody extends ObjectMeta {
  bytes: Uint8Array
  contentType: string
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function stripEtag(value: string | null): string {
  return (value ?? '').trim().replace(/^"|"$/g, '')
}

function mtimeOf(res: Response): number {
  const parsed = Date.parse(res.headers.get('last-modified') ?? '')
  return Number.isFinite(parsed) ? parsed : Date.now()
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** XML text from Kodo only contains the five predefined entities. */
function decodeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_match, entity: string) => {
    if (entity === 'amp') return '&'
    if (entity === 'lt') return '<'
    if (entity === 'gt') return '>'
    if (entity === 'quot') return '"'
    if (entity === 'apos') return "'"
    const code = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : _match
  })
}

function tagOf(xml: string, name: string): string | null {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)
  return match ? decodeXml(match[1]) : null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** Qiniu keeps base64 padding and only swaps +/ for -_ (see qiniu SDK util). */
function base64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_')
}

function base64UrlText(text: string): string {
  return base64Url(encoder.encode(text))
}

async function hmacSha1(text: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(text),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)))
}

/** Sign a management request: base64url(HMAC-SHA1(secret, path + '\n' + body)). */
async function qboxAuthorization(path: string, body: string, credentials: QiniuCredentials): Promise<string> {
  const sign = base64Url(await hmacSha1(credentials.secretKey, `${path}\n${body}`))
  return `QBox ${credentials.accessKey}:${sign}`
}

/** Build a folder key from an ALREADY normalized path (single-decode rule). */
function folderKey(normalized: string): string {
  return `${normalized}/`
}

/** Validate a key read back from storage without decoding it a second time. */
function storedPath(key: string): string | null {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) return null
  const parts = key.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts.join('/')
}

function visiblePath(path: string): boolean {
  return path.split('/').every((part, index) =>
    (index === 0 && part === TRASH_DIR) || !part.startsWith('.'),
  )
}

function assetKey(name: string): string {
  const parts = name.split('/')
  if (parts[0] === ASSETS_DIR) {
    if (parts.length !== 2) throw invalid('资产路径无效')
    return `${ASSETS_DIR}/${parts[1]}`
  }
  if (parts.length !== 1) throw invalid('资产名不能包含路径')
  return `${ASSETS_DIR}/${parts[0]}`
}

function validAssetName(name: string): boolean {
  if (name.length < 1 || name.length > 120) return false
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false
  if (/[\u0000-\u001f\u007f]/.test(name)) return false
  return name.lastIndexOf('.') > 0
}

function normalizeKey(input: string): string {
  try {
    return normalizePath(input)
  } catch (err) {
    throw invalid(err instanceof Error ? err.message : '路径不合法')
  }
}

function assertNotePath(path: string): string {
  const normalized = normalizeKey(path)
  if (!normalized.toLowerCase().endsWith(NOTE_EXT)) {
    throw invalid('笔记路径必须以 .md 结尾')
  }
  return normalized
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const MIME_EXT: Record<string, string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
}

export class QiniuStore implements NoteStore {
  /** Folder markers already confirmed/created by this process; avoids a HEAD per level per save. */
  private readonly knownFolders = new Set<string>()

  constructor(
    private readonly s3: S3Config,
    private readonly qiniu: QiniuCredentials,
  ) {}

  // ---------------------------------------------------------------- S3 verbs

  private async head(key: string): Promise<ObjectMeta | null> {
    const res = await s3Request(this.s3, { method: 'HEAD', key })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`读取对象信息失败（HTTP ${res.status}）`)
    return {
      etag: stripEtag(res.headers.get('etag')),
      size: Number(res.headers.get('content-length') ?? 0),
      mtime: mtimeOf(res),
    }
  }

  private async get(key: string): Promise<ObjectBody | null> {
    const res = await s3Request(this.s3, { method: 'GET', key })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`读取对象失败（HTTP ${res.status}）`)
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      etag: stripEtag(res.headers.get('etag')),
      size: Number(res.headers.get('content-length') ?? 0),
      mtime: mtimeOf(res),
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    }
  }

  private async put(key: string, bytes: Uint8Array, contentType?: string): Promise<string> {
    if (bytes.byteLength >= MULTIPART_THRESHOLD) return this.putMultipart(key, bytes, contentType)
    const res = await s3Request(this.s3, { method: 'PUT', key, body: bytes, contentType })
    if (!res.ok) {
      throw new Error(`写入对象失败（HTTP ${res.status}）：${await safeText(res)}`)
    }
    const etag = stripEtag(res.headers.get('etag'))
    if (etag) return etag
    return (await this.head(key))?.etag ?? ''
  }

  /** Qiniu's simple upload stops at 4 MB, so bigger blobs use S3 multipart. */
  private async putMultipart(key: string, bytes: Uint8Array, contentType?: string): Promise<string> {
    const init = await s3Request(this.s3, { method: 'POST', key, query: { uploads: '' }, contentType })
    if (!init.ok) throw new Error(`初始化分片上传失败（HTTP ${init.status}）`)
    const uploadId = tagOf(await init.text(), 'UploadId')
    if (!uploadId) throw new Error('初始化分片上传失败：缺少 UploadId')

    try {
      const parts: Array<{ number: number; etag: string }> = []
      for (let offset = 0, number = 1; offset < bytes.byteLength; offset += MULTIPART_PART, number++) {
        const chunk = bytes.slice(offset, Math.min(offset + MULTIPART_PART, bytes.byteLength))
        const res = await s3Request(this.s3, {
          method: 'PUT',
          key,
          query: { partNumber: String(number), uploadId },
          body: chunk,
          contentType,
        })
        if (!res.ok) throw new Error(`上传分片 ${number} 失败（HTTP ${res.status}）`)
        const etag = stripEtag(res.headers.get('etag'))
        if (!etag) throw new Error(`上传分片 ${number} 失败：缺少 ETag`)
        parts.push({ number, etag })
      }

      const body =
        '<CompleteMultipartUpload>' +
        parts
          .map((part) => `<Part><PartNumber>${part.number}</PartNumber><ETag>"${part.etag}"</ETag></Part>`)
          .join('') +
        '</CompleteMultipartUpload>'
      const done = await s3Request(this.s3, {
        method: 'POST',
        key,
        query: { uploadId },
        body,
        contentType: 'application/xml',
      })
      if (!done.ok) throw new Error(`完成分片上传失败（HTTP ${done.status}）`)
      const etag = tagOf(await done.text(), 'ETag')
      return stripEtag(etag) || (await this.head(key))?.etag || ''
    } catch (err) {
      // Best effort abort; never mask the original error.
      await s3Request(this.s3, { method: 'DELETE', key, query: { uploadId } }).catch(() => undefined)
      throw err
    }
  }

  private async listPage(
    prefix: string,
    token?: string,
  ): Promise<{ objects: Array<{ key: string; etag: string; size: number; mtime: number }>; next?: string }> {
    const res = await s3Request(this.s3, {
      method: 'GET',
      query: {
        'list-type': '2',
        prefix,
        'max-keys': '1000',
        'continuation-token': token,
      },
    })
    if (!res.ok) throw new Error(`列举对象失败（HTTP ${res.status}）：${await safeText(res)}`)
    const xml = await res.text()
    const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((match) => {
      const block = match[1]
      const lastModified = Date.parse(tagOf(block, 'LastModified') ?? '')
      return {
        key: tagOf(block, 'Key') ?? '',
        etag: stripEtag(tagOf(block, 'ETag')),
        size: Number(tagOf(block, 'Size') ?? 0),
        mtime: Number.isFinite(lastModified) ? lastModified : Date.now(),
      }
    })
    const truncated = (tagOf(xml, 'IsTruncated') ?? '').trim() === 'true'
    const next = truncated ? tagOf(xml, 'NextContinuationToken') ?? undefined : undefined
    return { objects, next }
  }

  private async listAll(prefix = '') {
    const objects: Array<{ key: string; etag: string; size: number; mtime: number }> = []
    let token: string | undefined
    for (let page = 0; page < 1000; page++) {
      const result = await this.listPage(prefix, token)
      objects.push(...result.objects)
      if (!result.next || result.next === token) break
      token = result.next
    }
    return objects
  }

  // ------------------------------------------------------- native batch API

  /** Run up to 1000 Qiniu batch ops (move/copy/delete) in one request.
   * Per-op errors listed in `ignoreCodes` are treated as success. */
  private async batch(ops: string[], ignoreCodes: number[] = []): Promise<void> {
    if (!ops.length) return
    for (let offset = 0; offset < ops.length; offset += BATCH_LIMIT) {
      const chunk = ops.slice(offset, offset + BATCH_LIMIT)
      // Qiniu signs the exact urlencoded body (qiniu SDK uses querystring.stringify).
      const params = new URLSearchParams()
      for (const op of chunk) params.append('op', op)
      const body = params.toString()
      const res = await fetch(this.qiniu.batchEndpoint || QBOX_BATCH_URL, {
        method: 'POST',
        headers: {
          authorization: await qboxAuthorization('/batch', body, this.qiniu),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      })
      // Qiniu answers a batch with 298 Multi-Status and per-op codes.
      if (!res.ok && res.status !== 298) {
        throw new Error(`批量操作失败（HTTP ${res.status}）：${await safeText(res)}`)
      }
      const results = (await res.json()) as Array<{ code?: number; data?: { error?: string }; error?: string }>
      const failures = results.filter(
        (item) => Number(item.code) !== 200 && !ignoreCodes.includes(Number(item.code)),
      )
      if (failures.length) {
        const detail = failures
          .slice(0, 3)
          .map((item) => `${item.code ?? '?'} ${item.data?.error ?? item.error ?? ''}`.trim())
          .join('；')
        throw new Error(`批量操作部分失败（${failures.length}/${results.length}）：${detail}`)
      }
    }
  }

  private entryOf(key: string): string {
    return base64UrlText(`${this.qiniu.bucket}:${key}`)
  }

  private async moveKeys(pairs: Array<{ from: string; to: string }>): Promise<void> {
    await this.batch(pairs.map((pair) => `/move/${this.entryOf(pair.from)}/${this.entryOf(pair.to)}`))
  }

  private async deleteKeys(keys: string[], ignoreCodes: number[] = []): Promise<void> {
    await this.batch(keys.map((key) => `/delete/${this.entryOf(key)}`), ignoreCodes)
  }

  // ------------------------------------------------------------- helpers

  private async putEmpty(key: string, contentType = R2_FOLDER_CT): Promise<void> {
    if (this.knownFolders.has(key)) return
    if (await this.head(key)) { this.knownFolders.add(key); return }
    await this.put(key, new Uint8Array(0), contentType)
    this.knownFolders.add(key)
  }

  /** Ensure ancestors exist so the sidebar can show folders for nested notes. */
  private async ensureParents(normalized: string): Promise<void> {
    const parts = normalized.split('/')
    let prefix = ''
    for (const part of parts.slice(0, -1)) {
      prefix = prefix ? `${prefix}/${part}` : part
      await this.putEmpty(`${prefix}/`)
    }
  }

  private async conflict(path: string): Promise<SyncConflict> {
    const current = await this.get(path)
    if (!current) {
      return { error: 'conflict', current: { path, content: '', version: '', mtime: 0 } }
    }
    return {
      error: 'conflict',
      current: {
        path,
        content: new TextDecoder().decode(current.bytes),
        version: current.etag,
        mtime: current.mtime,
      },
    }
  }

  // -------------------------------------------------------------- NoteStore

  async list(): Promise<Entry[]> {
    const objects = await this.listAll()
    const entries: Entry[] = []
    for (const obj of objects) {
      const key = obj.key
      if (key === ASSETS_DIR || key.startsWith(`${ASSETS_DIR}/`)) continue

      if (key.endsWith('/')) {
        const path = storedPath(key.slice(0, -1))
        if (!path || !visiblePath(path)) continue
        entries.push({ path, kind: 'folder', version: '', mtime: obj.mtime, size: 0 })
        continue
      }

      const path = storedPath(key)
      if (!path || !visiblePath(path) || !path.toLowerCase().endsWith(NOTE_EXT)) continue
      entries.push({
        path,
        kind: 'note',
        version: obj.etag,
        mtime: obj.mtime,
        size: obj.size,
      })
    }
    entries.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'))
    return entries
  }

  async read(path: string): Promise<NotePayload | null> {
    const key = assertNotePath(path)
    const obj = await this.get(key)
    if (!obj) return null
    return {
      path: key,
      content: new TextDecoder().decode(obj.bytes),
      version: obj.etag,
      mtime: obj.mtime,
    }
  }

  async write(req: SyncRequest): Promise<SyncResponse> {
    const path = assertNotePath(req.path)
    if (typeof req.content !== 'string') throw invalid('笔记内容必须是字符串')
    const bytes = encoder.encode(req.content)
    if (bytes.byteLength > MAX_NOTE_BYTES) throw invalid('笔记内容过大')

    const current = await this.head(path)
    const baseVersion = req.baseVersion || ''
    if (baseVersion) {
      if (!current || current.etag !== baseVersion) return this.conflict(path)
    } else if (current) {
      // Empty baseVersion means "create only" — never overwrite a note.
      return this.conflict(path)
    }

    // Validate every attachment before touching storage, and upload assets
    // before the note body so a failed save never leaves the note pointing at
    // missing files (mirrors the filesystem store's ordering).
    const prepared = (req.assets ?? []).map((asset) => this.prepareAsset(asset))
    const assets: string[] = []
    for (const item of prepared) assets.push(await this.putPreparedAsset(item))

    await this.ensureParents(path)
    const version = await this.put(path, bytes, 'text/markdown; charset=utf-8')
    const mtime = Date.now()
    return { note: { path, content: req.content, version, mtime }, assets }
  }

  async create(req: CreateRequest): Promise<Entry> {
    const path = assertNotePath(req.path)
    const existing = new Set((await this.list()).map((entry) => entry.path))
    const finalPath = uniquePath(path, existing)
    const result = await this.write({ path: finalPath, content: req.content ?? '', baseVersion: '' })
    if ('error' in result) throw invalid('创建笔记失败：目标已存在')
    return {
      path: finalPath,
      kind: 'note',
      version: result.note.version,
      mtime: result.note.mtime,
      size: encoder.encode(result.note.content).byteLength,
    }
  }

  async mkdir(path: string): Promise<Entry> {
    const normalized = normalizeKey(path)
    if (await this.head(normalized)) throw invalid('目标路径不是文件夹')
    const key = folderKey(normalized)
    const existing = await this.head(key)
    const mtime = existing ? existing.mtime : Date.now()
    await this.ensureParents(normalized)
    await this.putEmpty(key)
    return { path: normalized, kind: 'folder', version: '', mtime, size: 0 }
  }

  async move(req: MoveRequest): Promise<void> {
    const from = normalizeKey(req.from)
    const to = normalizeKey(req.to)
    if (from === to) return
    if (to.startsWith(`${from}/`)) throw invalid('不能把文件夹移动到自身内部')
    if ((await this.head(to)) || (await this.head(folderKey(to)))) {
      throw invalid('目标已存在')
    }

    const isFolder = !!(await this.head(folderKey(from)))
    if (!isFolder && !(await this.head(from))) throw invalid('来源不存在')
    const sourceKeys = isFolder
      ? (await this.listAll(folderKey(from))).map((obj) => obj.key)
      : [from]

    const pairs = sourceKeys.map((key) => ({ from: key, to: `${to}${key.slice(from.length)}` }))
    await this.moveKeys(pairs)
    for (const known of [...this.knownFolders]) {
      if (known === folderKey(from) || known.startsWith(folderKey(from))) this.knownFolders.delete(known)
    }
    await this.ensureParents(to)
  }

  async remove(path: string, purge: boolean): Promise<void> {
    const target = normalizeKey(path)
    if (target === TRASH_DIR || target.startsWith(`${TRASH_DIR}/`)) {
      if (!purge) throw invalid('不能把回收站自身移入回收站')
    }
    const isFolder = !!(await this.head(folderKey(target)))
    const keys = isFolder
      ? (await this.listAll(folderKey(target))).map((obj) => obj.key)
      : [target]
    if (!isFolder && !(await this.head(target))) throw invalid('目标不存在')

    const forgetFolders = () => {
      for (const known of [...this.knownFolders]) {
        if (known === folderKey(target) || known.startsWith(folderKey(target))) this.knownFolders.delete(known)
      }
    }

    if (purge) {
      await this.deleteKeys(keys)
      forgetFolders()
      return
    }

    // Keep the .trash folder marker so list() matches the other backends.
    await this.putEmpty(folderKey(TRASH_DIR))

    const name = sanitizeName(target.split('/').pop() ?? '') || '未命名'
    const stamp = Date.now()
    let dest = `${TRASH_DIR}/${stamp}-${name}`
    for (let i = 2; i < 10000; i++) {
      if (!(await this.head(dest)) && !(await this.head(folderKey(dest)))) break
      dest = `${TRASH_DIR}/${stamp}-${i}-${name}`
    }
    await this.moveKeys(keys.map((key) => ({ from: key, to: `${dest}${key.slice(target.length)}` })))
    forgetFolders()
  }

  private prepareAsset(asset: AssetUpload): { key: string; bytes: Uint8Array; mime: string } {
    if (!asset || typeof asset.data !== 'string') throw invalid('附件数据无效')
    const mime = String(asset.mime ?? '').toLowerCase()
    const allowedExt = MIME_EXT[mime]
    if (!allowedExt) throw invalid('不支持的附件类型')

    const clean = asset.data.replace(/\s/g, '')
    const urlSafe = clean.replace(/-/g, '+').replace(/_/g, '/')
    const padded = urlSafe + '='.repeat((4 - (urlSafe.length % 4)) % 4)
    let bytes: Uint8Array
    try {
      bytes = decodeBase64(padded)
    } catch {
      throw invalid('附件数据不是合法的 base64')
    }
    const canonical = bytesToBase64(bytes).replace(/=+$/, '')
    if (canonical !== urlSafe.replace(/=+$/, '')) throw invalid('附件数据不是合法的 base64')
    if (bytes.length === 0) throw invalid('附件内容为空')
    if (bytes.length > MAX_ASSET_BYTES) throw invalid('附件超过 8MB 限制')

    const name = typeof asset.name === 'string' ? asset.name : ''
    let key: string
    if (!name) {
      key = `${ASSETS_DIR}/${Date.now()}-${randomHex(8)}.${allowedExt[0]}`
    } else {
      if (!validAssetName(name)) throw invalid('附件名非法：必须是 1–120 字符的纯文件名')
      const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
      if (!allowedExt.includes(ext)) throw invalid(`附件扩展名与 MIME 不匹配：${mime}`)
      key = `${ASSETS_DIR}/${name}`
    }
    return { key, bytes, mime }
  }

  private async putPreparedAsset(item: { key: string; bytes: Uint8Array; mime: string }): Promise<string> {
    await this.put(item.key, item.bytes, item.mime)
    return item.key
  }

  async putAsset(asset: AssetUpload): Promise<string> {
    return this.putPreparedAsset(this.prepareAsset(asset))
  }

  async readAsset(name: string): Promise<{ data: Uint8Array; mime: string } | null> {
    const obj = await this.get(assetKey(name))
    if (!obj) return null
    return { data: obj.bytes, mime: obj.contentType || 'application/octet-stream' }
  }

  /** Objects directly under `.assets/`; folder markers and nested keys are not
   * assets. Unlike list(), this deliberately includes the hidden directory. */
  async listAssets(): Promise<AssetInfo[]> {
    const objects = await this.listAll(`${ASSETS_DIR}/`)
    const assets: AssetInfo[] = []
    for (const obj of objects) {
      if (obj.key.endsWith('/')) continue
      if (!isAssetPath(obj.key)) continue
      assets.push({ path: obj.key, size: obj.size, mtime: obj.mtime })
    }
    return assets
  }

  async deleteAssets(paths: string[]): Promise<void> {
    for (const path of paths) {
      if (!isAssetPath(path)) throw invalid('资产路径无效')
    }
    // Qiniu answers 612 for an object that is already gone.
    await this.deleteKeys(paths, [612])
  }

  async ping(): Promise<void> {
    // Any HTTP response (including 404 for a missing marker) proves the
    // storage service is reachable; only a thrown error means it is down.
    await this.head(folderKey(TRASH_DIR))
  }

  /**
   * Delete trashed notes older than `retentionDays` (0 disables cleanup).
   * Timestamp comes from the `.trash/<stamp>-<name>` key, like the Node store.
   */
  async cleanupTrash(retentionDays: number): Promise<number> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
    const objects = await this.listAll(folderKey(TRASH_DIR))
    const stale = objects
      .filter((obj) => !obj.key.endsWith('/'))
      .filter((obj) => {
        const file = obj.key.split('/').pop() ?? ''
        const match = /^(\d{10,})-/.exec(file)
        const stamp = match ? Number(match[1]) : obj.mtime
        return Number.isFinite(stamp) && stamp < cutoff
      })
      .map((obj) => obj.key)
    if (!stale.length) return 0
    await this.deleteKeys(stale)
    return stale.length
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300)
  } catch (err) {
    return errorText(err)
  }
}
