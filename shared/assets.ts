/** Pure helpers for `.assets/` references inside note bodies.
 * Safe to use in the browser, in Node and in Workers. */
import { ASSETS_DIR } from './paths'

const ASSET_PREFIX = `${ASSETS_DIR}/`

/** Control characters can never appear in a stored file name. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** One layer of percent-encoding, as produced by asset URLs. Malformed input
 * (a bare "%" that is not an escape) yields null instead of throwing. */
function decode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

/** A single file name directly under `.assets/` (no separators, no traversal). */
function isAssetName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..') &&
    !CONTROL_CHARS.test(name)
  )
}

/** Canonical `.assets/<name>` for an already decoded, already trimmed name. */
function canonical(name: string): string | null {
  return isAssetName(name) ? `${ASSET_PREFIX}${name}` : null
}

/** Trailing characters that belong to the surrounding prose rather than the
 * file name: a sentence period, a comma or a closing backtick. A final "." is
 * never meaningful because every stored asset ends with an extension. */
function trimTail(value: string): string {
  return value.replace(/[^A-Za-z0-9_%\-]+$/, '')
}

export function isAssetPath(path: string): boolean {
  if (typeof path !== 'string' || !path.startsWith(ASSET_PREFIX)) return false
  return isAssetName(path.slice(ASSET_PREFIX.length))
}

/** Accept `.assets/a.png`, `./.assets/a.png`, `/.assets/a.png` and their
 * percent-encoded forms; return the canonical `.assets/a.png`, else null. */
export function normalizeAssetRef(ref: string): string | null {
  if (typeof ref !== 'string') return null
  const decoded = decode(ref.trim())
  if (!decoded) return null
  let value = decoded
  if (value.startsWith('./')) value = value.slice(2)
  if (value.startsWith('/')) value = value.slice(1)
  if (!value.startsWith(ASSET_PREFIX)) return null
  return canonical(trimTail(value.slice(ASSET_PREFIX.length)))
}

/** Name characters in Markdown: stop at whitespace and at the delimiters of
 * links, HTML attributes and URLs. "/" also stops, so a nested path is seen as
 * multi-segment (and rejected) instead of being half-matched. */
const RAW_REF = /(?:\.\/|\/)?\.assets\/([^\s()"'<>\]?#\\/]+)/g

/** Any /api/asset URL, relative or absolute, up to the same delimiters. */
const QUERY_REF = /\/api\/asset\?[^\s()"'<>\]`]+/g

/** Scan Markdown (code blocks included — over-collecting only keeps files that
 * may still be referenced) and return canonical `.assets/<name>` paths. */
export function collectAssetRefs(markdown: string): Set<string> {
  const refs = new Set<string>()
  if (typeof markdown !== 'string') return refs

  for (const match of markdown.matchAll(RAW_REF)) {
    // A "/" right after the name means the path continues in another segment.
    const end = (match.index ?? 0) + match[0].length
    if (markdown[end] === '/') continue
    const ref = canonical(trimTail(decode(match[1] ?? '') ?? ''))
    if (ref) refs.add(ref)
  }

  for (const match of markdown.matchAll(QUERY_REF)) {
    let path: string | null = null
    try {
      path = new URL(match[0], 'http://localhost').searchParams.get('path')
    } catch {
      path = null
    }
    if (!path) continue
    // searchParams already decoded the value; only strip prefixes and prose.
    let value = path.trim()
    if (value.startsWith('./')) value = value.slice(2)
    if (value.startsWith('/')) value = value.slice(1)
    if (!value.startsWith(ASSET_PREFIX)) continue
    const ref = canonical(trimTail(value.slice(ASSET_PREFIX.length)))
    if (ref) refs.add(ref)
  }

  return refs
}
