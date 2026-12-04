/** Build the Qiniu-backed store for the Node server (PaaS / VPS deployments). */
import { QiniuStore } from '../cloudflare/qiniu/store'

export function qiniuStoreFromEnv(env: NodeJS.ProcessEnv = process.env): QiniuStore | null {
  const accessKey = env.QINIU_ACCESS_KEY?.trim() ?? ''
  const secretKey = env.QINIU_SECRET_KEY?.trim() ?? ''
  const bucket = env.QINIU_BUCKET?.trim() ?? ''
  if (!accessKey || !secretKey || !bucket) return null

  const region = env.QINIU_REGION?.trim() || 'cn-east-1'
  const endpoint = env.QINIU_ENDPOINT?.trim() || `https://s3.${region}.qiniucs.com`
  // Qiniu may assign a different S3 space name when the bucket name is taken.
  const s3Bucket = env.QINIU_S3_BUCKET?.trim() || bucket
  return new QiniuStore(
    { endpoint, region, bucket: s3Bucket, accessKey, secretKey },
    {
      accessKey,
      secretKey,
      bucket,
      batchEndpoint: env.QINIU_BATCH_ENDPOINT?.trim() || undefined,
    },
  )
}
