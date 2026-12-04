/**
 * Cloudflare Worker entry point for Quiet Web Notes.
 *
 * Routing and auth mirror server/app.ts + server/auth.ts so the web client
 * does not need changes. Only Web Crypto / Web platform APIs are used.
 */
import { API_VERSION, type AssetUpload, type NoteStore } from '../shared/types'
import type { Env, ExecutionContext, ScheduledEvent } from './env'
import { R2Store } from './store'
import { QiniuStore } from './qiniu/store'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const { pathname } = url

    try {
      if (pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true, version: API_VERSION })
      }

      const password = passwordOf(env)
      if (pathname === '/api/login' && request.method === 'POST') {
        const body = objectBody(await readJson(request))
        const input = typeof body.password === 'string' ? body.password : ''
        if (!(await checkPassword(input, password))) {
          return apiError(401, 'invalid_password', '密码错误')
        }
        return json({ token: await signToken(password) })
      }

      if (pathname.startsWith('/api/')) {
        // <img>/<a> asset requests use ?token= because they cannot set a header.
        const queryToken = pathname === '/api/asset' ? url.searchParams.get('token') : null
        const token = extractToken(request.headers.get('authorization'), queryToken)
        if (!token || !(await verifyToken(token, password))) {
          return apiError(401, 'unauthorized', '请先登录')
        }
      }

      const store: NoteStore = noteStore(env)

      if (pathname === '/api/tree' && request.method === 'GET') {
        return json({ entries: await store.list() })
      }

      if (pathname === '/api/note') {
        if (request.method === 'GET') {
          const note = await store.read(url.searchParams.get('path') ?? '')
          return note ? json(note) : apiError(404, 'not_found', '笔记不存在')
        }
        if (request.method === 'POST') {
          const body = objectBody(await readJson(request))
          return json(
            await store.create({
              path: requiredString(body, 'path'),
              content: typeof body.content === 'string' ? body.content : '',
            }),
          )
        }
        if (request.method === 'DELETE') {
          const purge = ['true', '1'].includes((url.searchParams.get('purge') ?? '').toLowerCase())
          await store.remove(url.searchParams.get('path') ?? '', purge)
          return json({ ok: true })
        }
      }

      if (pathname === '/api/sync' && request.method === 'POST') {
        const body = objectBody(await readJson(request))
        const path = requiredString(body, 'path')
        if (typeof body.content !== 'string') {
          return apiError(400, 'invalid_request', 'content 必须是字符串')
        }
        const result = await store.write({
          path,
          content: body.content,
          baseVersion: typeof body.baseVersion === 'string' ? body.baseVersion : '',
          assets: Array.isArray(body.assets) ? (body.assets as AssetUpload[]) : undefined,
        })
        // The Node server returns 409 with the conflict body.
        return json(result, 'error' in result ? 409 : 200)
      }

      if (pathname === '/api/folder' && request.method === 'POST') {
        const body = objectBody(await readJson(request))
        return json(await store.mkdir(requiredString(body, 'path')))
      }

      if (pathname === '/api/move' && request.method === 'PATCH') {
        const body = objectBody(await readJson(request))
        await store.move({
          from: requiredString(body, 'from'),
          to: requiredString(body, 'to'),
        })
        return json({ ok: true })
      }

      if (pathname === '/api/asset' && request.method === 'GET') {
        const asset = await store.readAsset(url.searchParams.get('path') ?? '')
        if (!asset) return apiError(404, 'not_found', '附件不存在')
        // Avoid BodyInit typing differences between DOM and Workers types.
        const buffer = new ArrayBuffer(asset.data.byteLength)
        new Uint8Array(buffer).set(asset.data)
        return new Response(buffer, {
          headers: {
            'content-type': asset.mime,
            'x-content-type-options': 'nosniff',
          },
        })
      }

      if (pathname.startsWith('/api/')) return apiError(404, 'not_found', '接口不存在')

      // Static assets from the Workers [assets] binding (see wrangler.toml).
      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request)
        if (res.status !== 404) return res
        // SPA deep links: the binding has no file at this path, so fall back
        // to index.html and let the client router handle it.
        if (request.method === 'GET' || request.method === 'HEAD') {
          const index = await env.ASSETS.fetch(new Request(new URL('/index.html', url.origin)))
          if (index.status !== 404) return index
        }
        return new Response('Not found', {
          status: 404,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        })
      }
      // Only when no assets binding is configured: show a short setup page.
      return new Response(INFO_PAGE, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    } catch (err) {
      if (err instanceof ApiError) return apiError(err.status, err.code, err.message)
      console.error('API 错误:', err instanceof Error ? `${err.name}: ${err.message}` : String(err))
      return apiError(500, 'error', '请求失败')
    }
  },

  /**
   * Cron entry point: drop trashed notes older than TRASH_RETENTION_DAYS.
   * Only the Qiniu store implements it today; R2 deployments keep the
   * previous behaviour (no automatic cleanup).
   */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const days = readRetentionDays(env.TRASH_RETENTION_DAYS)
    if (days <= 0 || !isQiniuEnv(env)) return
    ctx.waitUntil(
      (async () => {
        try {
          const removed = await qiniuStore(env).cleanupTrash(days)
          console.log(`回收站清理: ${removed} 个过期文件`)
        } catch (err) {
          console.error('回收站清理失败:', err instanceof Error ? err.message : String(err))
        }
      })(),
    )
  },
}

/** Pick the storage backend: an R2 binding wins, otherwise Qiniu. */
function noteStore(env: Env): NoteStore {
  if (env.BUCKET) return new R2Store(env.BUCKET)
  return qiniuStore(env)
}

function isQiniuEnv(env: Env): boolean {
  return !env.BUCKET && Boolean(env.QINIU_ACCESS_KEY && env.QINIU_SECRET_KEY && env.QINIU_BUCKET)
}

function qiniuStore(env: Env): QiniuStore {
  const accessKey = env.QINIU_ACCESS_KEY?.trim() ?? ''
  const secretKey = env.QINIU_SECRET_KEY?.trim() ?? ''
  const bucket = env.QINIU_BUCKET?.trim() ?? ''
  if (!accessKey || !secretKey || !bucket) {
    throw new ApiError(
      500,
      'storage_not_configured',
      '缺少七牛配置：请设置 QINIU_ACCESS_KEY、QINIU_SECRET_KEY、QINIU_BUCKET',
    )
  }
  const region = env.QINIU_REGION?.trim() || 'cn-east-1'
  const endpoint = env.QINIU_ENDPOINT?.trim() || `https://s3.${region}.qiniucs.com`
  // Qiniu may assign a different S3 space name when the bucket name is taken.
  const s3Bucket = env.QINIU_S3_BUCKET?.trim() || bucket
  return new QiniuStore(
    { endpoint, region, bucket: s3Bucket, accessKey, secretKey },
    { accessKey, secretKey, bucket, batchEndpoint: env.QINIU_BATCH_ENDPOINT?.trim() || undefined },
  )
}

function readRetentionDays(raw: string | undefined): number {
  if (raw === undefined || !raw.trim()) return 30
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : 30
}

function passwordOf(env: Env): string {
  // NOTES_PASSWORD is the Node server's variable; the other names are aliases
  // so a single Worker secret can be shared with the local deployment.
  return env.NOTES_PASSWORD || env.NOTE_PASSWORD || env.AUTH_SECRET || 'quietnotes'
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function apiError(status: number, code: string, message: string): Response {
  return json({ error: code, message }, status)
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new ApiError(400, 'invalid_body', '请求体必须是 JSON 对象')
  }
}

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'invalid_body', '请求体必须是 JSON 对象')
  }
  return value as Record<string, unknown>
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || !value) {
    throw new ApiError(400, 'invalid_request', `${key} 不能为空`)
  }
  return value
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000
const SECRET_PREFIX = 'quietnotes-token:v1:'

async function digest(text: string) {
  const hashed = await crypto.subtle.digest('SHA-256', encoder.encode(text))
  // Copy into a plain ArrayBuffer-backed view so it is a valid BufferSource.
  const out = new Uint8Array(new ArrayBuffer(hashed.byteLength))
  out.set(new Uint8Array(hashed))
  return out
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function byteEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a[i] ^ b[i]
  return diff === 0
}

/**
 * Node equivalents (server/auth.ts), byte-for-byte compatible:
 *
 *   const secret = createHash('sha256').update(`quietnotes-token:v1:${password}`).digest()
 *   const payload = Buffer.from(JSON.stringify({ exp: Date.now() + ttlMs })).toString('base64url')
 *   const sig = createHmac('sha256', secret).update(payload).digest('base64url')
 *   token = `${payload}.${sig}`
 *
 * The Worker imports the SHA-256 digest as an HMAC key via Web Crypto, which
 * produces the same signature. Worker-issued tokens are accepted by Node and
 * vice versa as long as both use the same password. `timingSafeEqual` has no
 * Workers equivalent; byteEqual is the closest Web-only substitute.
 */
async function hmacKey(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    await digest(`${SECRET_PREFIX}${password}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
}

async function signToken(password: string, ttlMs = TOKEN_TTL_MS): Promise<string> {
  const payload = bytesToBase64Url(encoder.encode(JSON.stringify({ exp: Date.now() + ttlMs })))
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(password), encoder.encode(payload))
  return `${payload}.${bytesToBase64Url(new Uint8Array(sig))}`
}

async function verifyToken(token: string, password: string): Promise<boolean> {
  if (typeof token !== 'string') return false
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1) return false
  const payload = token.slice(0, dot)
  const signature = token.slice(dot + 1)

  let provided: Uint8Array
  try {
    provided = base64UrlToBytes(signature)
  } catch {
    return false
  }
  const expected = new Uint8Array(
    await crypto.subtle.sign('HMAC', await hmacKey(password), encoder.encode(payload)),
  )
  if (!byteEqual(provided, expected)) return false

  try {
    const parsed: unknown = JSON.parse(decoder.decode(base64UrlToBytes(payload)))
    if (!parsed || typeof parsed !== 'object') return false
    const exp = (parsed as { exp?: unknown }).exp
    return typeof exp === 'number' && Number.isFinite(exp) && exp > Date.now()
  } catch {
    return false
  }
}

/** Compare SHA-256 digests, as server/auth.ts does. */
async function checkPassword(input: string, configured: string): Promise<boolean> {
  if (typeof input !== 'string') return false
  return byteEqual(await digest(input), await digest(configured))
}

function extractToken(authHeader: string | null, queryToken: string | null): string | null {
  if (authHeader) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim())
    if (match?.[1]) return match[1]
  }
  return queryToken || null
}

const INFO_PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Quiet Notes Worker</title></head>
<body><h1>Quiet Notes Worker</h1>
<p>Worker 与 R2 后端已就绪，但没有找到静态资源。请先运行 <code>npm run build</code>，再执行 <code>npx wrangler deploy -c cloudflare/wrangler.toml</code>。</p>
</body></html>`
