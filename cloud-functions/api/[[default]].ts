/**
 * EdgeOne Makers (Tencent Cloud) entry point.
 *
 * EdgeOne Cloud Functions expose a fetch-style handler: `onRequest(context)`
 * with `context.request` / `context.env`. The existing Worker handler already
 * has that shape, so the whole API (Qiniu store included) runs here unchanged.
 *
 * Routing is file-based: this file catches every /api/* request.
 * Env vars: NOTES_PASSWORD, QINIU_ACCESS_KEY, QINIU_SECRET_KEY,
 *           QINIU_BUCKET, QINIU_REGION, TRASH_RETENTION_DAYS.
 */
import worker from '../../cloudflare/worker'
import type { Env } from '../../cloudflare/env'

interface EdgeOneContext {
  request: Request
  env: Record<string, string | undefined>
}

export const onRequest = async (context: EdgeOneContext): Promise<Response> =>
  worker.fetch(context.request, context.env as unknown as Env)
