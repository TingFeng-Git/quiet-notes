import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { awsEncode, encodeKeyPath, signRequest, type S3Config } from '../../cloudflare/qiniu/sigv4'

const config: S3Config = {
  endpoint: 'https://s3.cn-east-1.qiniucs.com',
  region: 'cn-east-1',
  bucket: 'quiet-notes',
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
}

/**
 * Independent SigV4 reference built on node:crypto. It parses the URL and the
 * headers the signer produced and re-derives the signature following the spec,
 * so a canonicalisation bug in sigv4.ts fails this test.
 */
function referenceSignature(
  method: string,
  url: string,
  headers: Record<string, string>,
  authorization: string,
): string {
  const parsed = new URL(url)
  const canonicalUri = parsed.pathname
  const pairs = [...parsed.searchParams.entries()]
    .map(([name, value]) => [awsEncode(name), awsEncode(value)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
  const canonicalQuery = pairs.map(([name, value]) => `${name}=${value}`).join('&')

  const signedHeaders = /SignedHeaders=([^,]+)/.exec(authorization)![1].split(';')
  const canonicalHeaders = signedHeaders
    .map((name) => `${name}:${headers[name] ?? ''}\n`)
    .join('')
  const payloadHash = headers['x-amz-content-sha256']
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders.join(';'),
    payloadHash,
  ].join('\n')

  const credential = /Credential=([^,]+)/.exec(authorization)![1]
  const scope = credential.split('/').slice(1).join('/')
  const amzDate = headers['x-amz-date']
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')

  const kDate = createHmac('sha256', `AWS4${config.secretKey}`).update(scope.split('/')[0]).digest()
  const kRegion = createHmac('sha256', kDate).update(config.region).digest()
  const kService = createHmac('sha256', kRegion).update('s3').digest()
  const kSigning = createHmac('sha256', kService).update('aws4_request').digest()
  return createHmac('sha256', kSigning).update(stringToSign).digest('hex')
}

describe('awsEncode', () => {
  it('follows RFC 3986 instead of encodeURIComponent quirks', () => {
    expect(awsEncode("a b+c!'()*~")).toBe('a%20b%2Bc%21%27%28%29%2A~')
    expect(encodeKeyPath('工作/周报 1+1.md')).toBe('%E5%B7%A5%E4%BD%9C/%E5%91%A8%E6%8A%A5%201%2B1.md')
  })
})

describe('signRequest', () => {
  const now = new Date('2026-12-04T13:45:00.000Z')

  it('signs a GET with the documented header set', async () => {
    const signed = await signRequest(config, { method: 'GET', key: 'notes/日记 1.md' }, now)
    expect(signed.headers['x-amz-date']).toBe('20261204T134500Z')
    expect(signed.headers['x-amz-content-sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(signed.url).toBe(
      'https://s3.cn-east-1.qiniucs.com/quiet-notes/notes/%E6%97%A5%E8%AE%B0%201.md',
    )
    const expected = referenceSignature('GET', signed.url, signed.headers, signed.authorization)
    expect(signed.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261204\/cn-east-1\/s3\/aws4_request, /)
    expect(signed.authorization.endsWith(`Signature=${expected}`)).toBe(true)
  })

  it('signs a PUT body hash and query sorting', async () => {
    const body = new TextEncoder().encode('# 标题\n')
    const signed = await signRequest(
      config,
      { method: 'PUT', key: 'a.md', body, contentType: 'text/markdown; charset=utf-8' },
      now,
    )
    const expectedPayload = createHash('sha256').update(Buffer.from(body)).digest('hex')
    expect(signed.headers['x-amz-content-sha256']).toBe(expectedPayload)
    expect(signed.headers['content-type']).toBe('text/markdown; charset=utf-8')

    const expected = referenceSignature('PUT', signed.url, signed.headers, signed.authorization)
    expect(signed.authorization.endsWith(`Signature=${expected}`)).toBe(true)
  })

  it('sorts and encodes list queries', async () => {
    const signed = await signRequest(
      config,
      {
        method: 'GET',
        query: { prefix: '工作/', 'list-type': '2', 'max-keys': '1000', 'continuation-token': undefined },
      },
      now,
    )
    expect(signed.url).toBe(
      'https://s3.cn-east-1.qiniucs.com/quiet-notes?list-type=2&max-keys=1000&prefix=%E5%B7%A5%E4%BD%9C%2F',
    )
    const expected = referenceSignature('GET', signed.url, signed.headers, signed.authorization)
    expect(signed.authorization.endsWith(`Signature=${expected}`)).toBe(true)
  })

  it('is deterministic for the same instant', async () => {
    const first = await signRequest(config, { method: 'HEAD', key: 'x.md' }, now)
    const second = await signRequest(config, { method: 'HEAD', key: 'x.md' }, now)
    expect(second.authorization).toBe(first.authorization)
  })
})
