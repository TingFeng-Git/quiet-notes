/** Fastify HTTP layer for the NoteStore. */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { lstat, readFile } from 'node:fs/promises'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { extname, resolve, sep } from 'node:path'
import { API_VERSION, type AssetUpload, type NoteStore } from '../shared/types'
import { checkPassword, extractToken, signToken, verifyToken } from './auth'
import type { Config } from './config'

class ApiError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

function urlOf(request: FastifyRequest): URL {
  return new URL(request.raw.url ?? '/', 'http://localhost')
}

function objectBody(request: FastifyRequest): Record<string, unknown> {
  const body = request.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', '请求体必须是 JSON 对象')
  }
  return body as Record<string, unknown>
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || !value) {
    throw new ApiError(400, 'invalid_request', `${key} 不能为空`)
  }
  return value
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function inside(target: string, root: string): boolean {
  return target === root || target.startsWith(root + sep)
}

function cacheControlFor(rel: string): string {
  const base = rel.split('/').pop() ?? rel
  if (rel === 'index.html' || base === 'sw.js' || base === 'registerSW.js' || base === 'manifest.webmanifest' || base === 'theme-init.js') {
    return 'no-cache'
  }
  // Vite emits content-hashed file names under /assets/ — safe to pin forever.
  if (rel.startsWith('assets/') && base.includes('-')) return 'public, max-age=31536000, immutable'
  return 'public, max-age=86400'
}

async function serveDist(distDir: string, pathname: string): Promise<{ data: Buffer; mime: string; cacheControl: string } | null> {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  let rel = decoded.replace(/^\/+/, '')
  if (rel.split('/').some((part) => part === '..' || part === '.')) return null
  if (!rel) rel = 'index.html'

  const abs = resolve(distDir, rel)
  if (inside(abs, distDir)) {
    try {
      const st = await lstat(abs)
      if (st.isFile()) {
        const mime = STATIC_MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream'
        return { data: await readFile(abs), mime, cacheControl: cacheControlFor(rel) }
      }
    } catch {
      // fall through to the SPA index
    }
  }

  const index = resolve(distDir, 'index.html')
  try {
    const st = await lstat(index)
    if (st.isFile()) return { data: await readFile(index), mime: 'text/html; charset=utf-8', cacheControl: 'no-cache' }
  } catch {
    // no built client
  }
  return null
}

export function buildApp(store: NoteStore, config: Config): FastifyInstance {
  // Notes can be up to 4MB and base64 attachments up to 8MB (~11MB on the
  // wire) each; a save may batch several images, so keep generous headroom.
  const app = Fastify({
    logger: config.isProduction ? { level: 'info' } : false,
    bodyLimit: 64 * 1024 * 1024,
  })
  const gzipAsync = promisify(gzip)
  // Baseline security headers on every response, plus gzip for buffered
  // text payloads (all of ours are buffered). Done by hand because
  // @fastify/compress's global hook does not apply to routes defined
  // before its deferred plugin registration loads.
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Frame-Options', 'DENY')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; " +
      "worker-src 'self' blob:; frame-ancestors 'none'",
    )
    const acceptsGzip = (request.headers['accept-encoding'] ?? '').includes('gzip')
    const contentType = String(reply.getHeader('content-type') ?? '')
    const compressible = /json|text\/|javascript|css|svg|xml/.test(contentType)
    const buffer = Buffer.isBuffer(payload)
      ? payload
      : typeof payload === 'string'
        ? Buffer.from(payload)
        : null
    if (acceptsGzip && compressible && buffer && buffer.length > 1024) {
      reply.header('Content-Encoding', 'gzip')
      reply.header('Vary', 'Accept-Encoding')
      reply.removeHeader('content-length')
      return gzipAsync(buffer)
    }
    return payload
  })

  // In-memory login throttling: at most 10 failures per IP per minute.
  const loginFailures = new Map<string, number[]>()
  function loginRateLimited(ip: string): boolean {
    const now = Date.now()
    const recent = (loginFailures.get(ip) ?? []).filter((t) => now - t < 60_000)
    if (recent.length >= 10) { loginFailures.set(ip, recent); return true }
    if (recent.length === 0) loginFailures.delete(ip)
    else loginFailures.set(ip, recent)
    return false
  }
  function recordLoginFailure(ip: string): void {
    const now = Date.now()
    const recent = (loginFailures.get(ip) ?? []).filter((t) => now - t < 60_000)
    recent.push(now)
    loginFailures.set(ip, recent)
  }

  app.setErrorHandler((err: unknown, _request, reply) => {
    const error = err as { statusCode?: number; code?: string; message?: string }
    const sc = error.statusCode
    const known = err instanceof ApiError
    const has4xx = typeof sc === 'number' && sc >= 400 && sc < 500
    // ApiError keeps its own status; Fastify's 4xx keep theirs; everything
    // else is a genuine server failure and must be reported as 500.
    const status = known ? (error.statusCode ?? 400) : has4xx ? sc : 500
    const code = known || has4xx ? error.code || 'error' : 'error'
    // Never leak internal details (paths, stack fragments) to production clients.
    const message = config.isProduction && !known ? '请求失败' : error.message || '请求失败'
    reply.code(status).send({ error: code, message })
  })

  // Everything under /api/ except login and health requires a valid token.
  app.addHook('onRequest', async (request, reply) => {
    const url = urlOf(request)
    const path = url.pathname
    if (!path.startsWith('/api/') || path === '/api/login' || path === '/api/health') return

    // Query tokens are only accepted for <img>/<a> asset requests.
    const queryToken = path === '/api/asset' ? url.searchParams.get('token') : null
    const token = extractToken(request.headers.authorization, queryToken)
    if (!token || !verifyToken(token, config.password)) {
      return reply.code(401).send({ error: 'unauthorized', message: '请先登录' })
    }
  })

  app.get('/api/health', async (_request, reply) => {
    try {
      await Promise.race([
        store.ping?.() ?? Promise.resolve(),
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('storage ping timeout')), 3000).unref()
        }),
      ])
    } catch {
      return reply.code(503).send({ ok: false, version: API_VERSION })
    }
    return { ok: true, version: API_VERSION }
  })

  app.post('/api/login', async (request, reply) => {
    const ip = request.ip || 'unknown'
    if (loginRateLimited(ip)) {
      return reply.code(429).send({ error: 'rate_limited', message: '尝试次数过多，请稍后再试' })
    }
    const body = objectBody(request)
    const password = typeof body.password === 'string' ? body.password : ''
    if (!checkPassword(password, config.password)) {
      recordLoginFailure(ip)
      return reply.code(401).send({ error: 'invalid_password', message: '密码错误' })
    }
    loginFailures.delete(ip)
    return { token: signToken(config.password) }
  })

  app.get('/api/tree', async () => ({ entries: await store.list() }))

  app.get('/api/note', async (request, reply) => {
    const path = urlOf(request).searchParams.get('path') ?? ''
    const note = await store.read(path)
    if (!note) return reply.code(404).send({ error: 'not_found', message: '笔记不存在' })
    return note
  })

  app.post('/api/note', async (request) => {
    const body = objectBody(request)
    const path = requiredString(body, 'path')
    const content = typeof body.content === 'string' ? body.content : ''
    return store.create({ path, content })
  })

  app.post('/api/sync', async (request, reply) => {
    const body = objectBody(request)
    const path = requiredString(body, 'path')
    if (typeof body.content !== 'string') {
      throw new ApiError(400, 'invalid_request', 'content 必须是字符串')
    }
    const baseVersion = typeof body.baseVersion === 'string' ? body.baseVersion : ''
    const assets = Array.isArray(body.assets) ? (body.assets as AssetUpload[]) : undefined
    const result = await store.write({ path, content: body.content, baseVersion, assets })
    if ('error' in result) return reply.code(409).send(result)
    return result
  })

  app.post('/api/folder', async (request) => {
    const path = requiredString(objectBody(request), 'path')
    return store.mkdir(path)
  })

  app.patch('/api/move', async (request) => {
    const body = objectBody(request)
    await store.move({
      from: requiredString(body, 'from'),
      to: requiredString(body, 'to'),
    })
    return { ok: true }
  })

  app.delete('/api/note', async (request) => {
    const url = urlOf(request)
    const path = url.searchParams.get('path') ?? ''
    const purge = ['true', '1'].includes((url.searchParams.get('purge') ?? '').toLowerCase())
    await store.remove(path, purge)
    return { ok: true }
  })

  app.get('/api/asset', async (request, reply) => {
    const path = urlOf(request).searchParams.get('path') ?? ''
    const asset = await store.readAsset(path)
    if (!asset) return reply.code(404).send({ error: 'not_found', message: '附件不存在' })
    return reply
      .header('Content-Type', asset.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .send(Buffer.from(asset.data))
  })

  // In production serve the built Vite client; no @fastify/static dependency required.
  if (config.isProduction) {
    const distDir = resolve(process.cwd(), 'dist')
    app.setNotFoundHandler(async (request, reply) => {
      const path = urlOf(request).pathname
      if (path.startsWith('/api/')) {
        return reply.code(404).send({ error: 'not_found', message: '接口不存在' })
      }
      const file = await serveDist(distDir, path)
      if (!file) return reply.code(404).type('text/plain; charset=utf-8').send('Not found')
      return reply.type(file.mime).header('Cache-Control', file.cacheControl).send(file.data)
    })
  }

  return app
}
