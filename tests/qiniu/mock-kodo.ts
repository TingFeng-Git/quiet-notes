/**
 * In-memory stand-in for Qiniu Kodo: the S3-compatible surface the store uses
 * (ListObjectsV2, HEAD/GET/PUT/DELETE, multipart) plus the native /batch API.
 * Signatures are not verified here; SigV4 is covered by sigv4.test.ts.
 */

export interface MockObject {
  bytes: Uint8Array
  mtime: number
  contentType: string
  etag: string
}

interface Upload {
  key: string
  parts: Map<number, Uint8Array>
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function base64UrlDecode(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

export class MockKodo {
  readonly objects = new Map<string, MockObject>()
  private uploads = new Map<string, Upload>()
  private seq = 0
  readonly requests: Array<{ method: string; key: string }> = []

  constructor(
    readonly bucket = 'quiet-notes',
    readonly space = 'quiet-notes',
    private readonly origin = 'https://s3.cn-east-1.qiniucs.com',
  ) {}

  private keyOf(pathname: string): string | null {
    const prefix = `/${this.space}`
    if (!pathname.startsWith(prefix)) return null
    const rest = pathname.slice(prefix.length).replace(/^\//, '')
    return rest ? decodeURIComponent(rest) : ''
  }

  private nextEtag(): string {
    this.seq += 1
    return `etag-${this.seq}`
  }

  private headers(obj: MockObject): Headers {
    return new Headers({
      etag: `"${obj.etag}"`,
      'content-length': String(obj.bytes.byteLength),
      'last-modified': new Date(obj.mtime).toUTCString(),
      'content-type': obj.contentType,
    })
  }

  private json(data: unknown): Response {
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()

    // Native batch API (management host).
    if (url.pathname === '/batch') {
      const body = String(init?.body ?? '')
      const results = body
        .split('&')
        .filter((part) => part.startsWith('op='))
        .map((part) => this.applyOp(part.slice(3)))
      return this.json(results)
    }

    const key = this.keyOf(url.pathname)
    if (key === null) return new Response('wrong bucket', { status: 400 })
    this.requests.push({ method, key })

    const listType = url.searchParams.get('list-type')
    if (method === 'GET' && !key && listType === '2') {
      return new Response(this.listXml(url.searchParams.get('prefix') ?? ''), {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      })
    }

    // Multipart upload.
    if (method === 'POST' && key && url.searchParams.has('uploads')) {
      const uploadId = `upload-${++this.seq}`
      this.uploads.set(uploadId, { key, parts: new Map() })
      return new Response(
        `<InitiateMultipartUploadResult><Bucket>${this.bucket}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
        { status: 200, headers: { 'content-type': 'application/xml' } },
      )
    }
    if (method === 'PUT' && key && url.searchParams.has('uploadId')) {
      const uploadId = url.searchParams.get('uploadId')!
      const upload = this.uploads.get(uploadId)
      if (!upload) return new Response('no upload', { status: 404 })
      upload.parts.set(Number(url.searchParams.get('partNumber')), new Uint8Array(await new Response(init?.body).arrayBuffer()))
      return new Response(null, { status: 200, headers: { etag: `"part-${url.searchParams.get('partNumber')}"` } })
    }
    if (method === 'POST' && key && url.searchParams.has('uploadId')) {
      const upload = this.uploads.get(url.searchParams.get('uploadId')!)
      if (!upload) return new Response('no upload', { status: 404 })
      const ordered = [...upload.parts.entries()].sort((a, b) => a[0] - b[0])
      const total = ordered.reduce((sum, [, bytes]) => sum + bytes.byteLength, 0)
      const merged = new Uint8Array(total)
      let offset = 0
      for (const [, bytes] of ordered) {
        merged.set(bytes, offset)
        offset += bytes.byteLength
      }
      const obj: MockObject = {
        bytes: merged,
        mtime: Date.now(),
        contentType: 'application/octet-stream',
        etag: this.nextEtag(),
      }
      this.objects.set(upload.key, obj)
      this.uploads.delete(url.searchParams.get('uploadId')!)
      return new Response(
        `<CompleteMultipartUploadResult><Key>${escapeXml(key)}</Key><ETag>"${obj.etag}"</ETag></CompleteMultipartUploadResult>`,
        { status: 200, headers: { 'content-type': 'application/xml' } },
      )
    }

    if (method === 'HEAD') {
      const obj = this.objects.get(key)
      return obj ? new Response(null, { status: 200, headers: this.headers(obj) }) : new Response(null, { status: 404 })
    }

    if (method === 'GET') {
      const obj = this.objects.get(key)
      return obj ? new Response(obj.bytes, { status: 200, headers: this.headers(obj) }) : new Response(null, { status: 404 })
    }

    if (method === 'PUT') {
      const bytes =
        init?.body instanceof Uint8Array
          ? init.body
          : new Uint8Array(await new Response(init?.body ?? '').arrayBuffer())
      const obj: MockObject = {
        bytes,
        mtime: Date.now(),
        contentType: String((init?.headers as Record<string, string> | undefined)?.['content-type'] ?? 'application/octet-stream'),
        etag: this.nextEtag(),
      }
      this.objects.set(key, obj)
      return new Response(null, { status: 200, headers: this.headers(obj) })
    }

    if (method === 'DELETE') {
      this.objects.delete(key)
      return new Response(null, { status: 204 })
    }

    return new Response('unsupported', { status: 405 })
  }

  private applyOp(op: string): { code: number } {
    const [kind, ...rest] = op.split('/')
    if (kind === 'delete') {
      const key = this.decodeEntry(rest[0])
      if (!this.objects.has(key)) return { code: 612 }
      this.objects.delete(key)
      return { code: 200 }
    }
    if (kind === 'move') {
      const from = this.decodeEntry(rest[0])
      const to = this.decodeEntry(rest[1])
      const obj = this.objects.get(from)
      if (!obj) return { code: 612 }
      if (this.objects.has(to)) return { code: 614 }
      this.objects.delete(from)
      this.objects.set(to, obj)
      return { code: 200 }
    }
    return { code: 400 }
  }

  private decodeEntry(encoded: string): string {
    const raw = base64UrlDecode(encoded)
    return raw.slice(raw.indexOf(':') + 1)
  }

  private listXml(prefix: string): string {
    const entries = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(
        ([key, obj]) =>
          `<Contents><Key>${escapeXml(key)}</Key><LastModified>${new Date(obj.mtime).toISOString()}</LastModified>` +
          `<ETag>"${obj.etag}"</ETag><Size>${obj.bytes.byteLength}</Size><StorageClass>STANDARD</StorageClass></Contents>`,
      )
      .join('')
    return (
      `<ListBucketResult><Name>${this.bucket}</Name><Prefix>${escapeXml(prefix)}</Prefix>` +
      `<KeyCount>${this.objects.size}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>` +
      `${entries}</ListBucketResult>`
    )
  }
}
