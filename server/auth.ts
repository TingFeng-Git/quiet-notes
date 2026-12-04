/** Single-user password login with HMAC-SHA256 signed, expiring tokens.
 * No external dependencies — only node:crypto. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

/** Derive a stable secret from the configured password. */
function secret(password: string): Buffer {
  return createHash('sha256').update(`quietnotes-token:v1:${password}`).digest()
}

/** Constant-time password comparison (compare fixed-length digests). */
export function checkPassword(input: string, configuredPassword: string): boolean {
  if (typeof input !== 'string') return false
  const a = createHash('sha256').update(input, 'utf8').digest()
  const b = createHash('sha256').update(configuredPassword, 'utf8').digest()
  return timingSafeEqual(a, b)
}

/** Create a `base64url(payload).base64url(signature)` token valid for 7 days. */
export function signToken(password: string, ttlMs: number = TOKEN_TTL_MS): string {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + ttlMs }), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret(password)).update(payload).digest('base64url')
  return `${payload}.${sig}`
}

/** Verify signature and expiry. Returns false for any malformed input. */
export function verifyToken(token: string, password: string): boolean {
  if (typeof token !== 'string') return false
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1) return false

  const payload = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const expected = createHmac('sha256', secret(password)).update(payload).digest()
  const provided = Buffer.from(sig, 'base64url')
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return false

  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object') return false
    const exp = (parsed as { exp?: unknown }).exp
    return typeof exp === 'number' && Number.isFinite(exp) && exp > Date.now()
  } catch {
    return false
  }
}

/** Prefer an `Authorization: Bearer` header; the query parameter is used by
 * <img>/<a> tag asset requests. */
export function extractToken(authHeader: string | undefined, queryToken: string | null): string | null {
  if (authHeader) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim())
    if (match?.[1]) return match[1]
  }
  if (queryToken) return queryToken
  return null
}
