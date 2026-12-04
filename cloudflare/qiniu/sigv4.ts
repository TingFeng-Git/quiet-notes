/**
 * Minimal AWS Signature V4 client for Qiniu Kodo's S3-compatible API.
 *
 * Qiniu documents standard SigV4 support (request-header signing) with
 * path-style addressing:
 *   https://developer.qiniu.com/kodo/4093/s3-authentication
 *   https://developer.qiniu.com/kodo/4088/s3-access-domainname
 *
 * Only Web platform APIs are used so this runs unchanged in Workers and in
 * Node 18+ (tests). No @aws-sdk dependency is needed.
 */

export interface S3Config {
  /** Service endpoint, e.g. https://s3.cn-east-1.qiniucs.com */
  endpoint: string
  /** Region id, e.g. cn-east-1 (used in the credential scope). */
  region: string
  /** S3 space name (may differ from the bucket name; see the Qiniu console). */
  bucket: string
  accessKey: string
  secretKey: string
}

export interface S3RequestInit {
  method: 'GET' | 'PUT' | 'HEAD' | 'POST' | 'DELETE'
  /** Object key; omit or '' for bucket-level operations. */
  key?: string
  /** Query parameters; undefined values are skipped. */
  query?: Record<string, string | undefined>
  body?: Uint8Array | string
  contentType?: string
  /** Extra unsigned headers (e.g. x-amz-copy-source). */
  headers?: Record<string, string>
}

const encoder = new TextEncoder()
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** TS 5.7 narrows Uint8Array to ArrayBufferLike; Web Crypto wants BufferSource. */
function bufferOf(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bufferOf(bytes))))
}

async function hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const raw = typeof key === 'string' ? encoder.encode(key) : key
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    bufferOf(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data)))
}

/** RFC 3986 encoding as AWS expects it (encodeURIComponent leaves !'()* alone). */
export function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

/** Encode an object key for the path, preserving '/' separators. */
export function encodeKeyPath(key: string): string {
  return key.split('/').map(awsEncode).join('/')
}

function amzDate(date: Date): { full: string; short: string } {
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return { full: iso, short: iso.slice(0, 8) }
}

export async function signRequest(
  config: S3Config,
  init: S3RequestInit,
  now: Date = new Date(),
): Promise<{ authorization: string; headers: Record<string, string>; url: string }> {
  const endpoint = new URL(config.endpoint)
  // A trailing slash is meaningful for folder marker keys ("工作/"), so only
  // omit it for bucket-level calls (no key).
  const key = init.key ?? ''
  const uri = key
    ? `/${awsEncode(config.bucket)}/${encodeKeyPath(key)}`
    : `/${awsEncode(config.bucket)}`

  const queryEntries = Object.entries(init.query ?? {})
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [awsEncode(name), awsEncode(value as string)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
  const canonicalQuery = queryEntries.map(([name, value]) => `${name}=${value}`).join('&')
  const search = queryEntries.map(([name, value]) => `${name}=${value}`).join('&')

  const bodyBytes =
    init.body === undefined ? new Uint8Array(0) : typeof init.body === 'string' ? encoder.encode(init.body) : init.body
  const payloadHash = bodyBytes.byteLength === 0 ? EMPTY_SHA256 : await sha256Hex(bodyBytes)

  const { full, short } = amzDate(now)
  const headers: Record<string, string> = {
    host: endpoint.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': full,
  }
  if (init.contentType) headers['content-type'] = init.contentType
  for (const [name, value] of Object.entries(init.headers ?? {})) headers[name.toLowerCase()] = value

  // Sign the mandatory headers only; additional headers stay unsigned (valid SigV4).
  const signedHeaderNames = ['host', 'x-amz-content-sha256', 'x-amz-date']
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${(headers[name] ?? '').trim()}\n`)
    .join('')
  const signedHeaders = signedHeaderNames.join(';')

  const canonicalRequest = [
    init.method,
    uri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const scope = `${short}/${config.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    full,
    scope,
    await sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = await hmac(`AWS4${config.secretKey}`, short)
  const kRegion = await hmac(kDate, config.region)
  const kService = await hmac(kRegion, 's3')
  const kSigning = await hmac(kService, 'aws4_request')
  const signature = toHex(await hmac(kSigning, stringToSign))

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`

  headers.authorization = authorization
  const url = `${config.endpoint.replace(/\/$/, '')}${uri}${search ? `?${search}` : ''}`
  return { authorization, headers, url }
}

/** Perform a signed request against the S3-compatible endpoint. */
export async function s3Request(
  config: S3Config,
  init: S3RequestInit,
  now: Date = new Date(),
): Promise<Response> {
  const signed = await signRequest(config, init, now)
  // `host` is set by fetch itself and must not be passed explicitly.
  const headers = { ...signed.headers }
  delete headers.host
  return fetch(signed.url, {
    method: init.method,
    headers,
    body: init.body as BodyInit | undefined,
  })
}
