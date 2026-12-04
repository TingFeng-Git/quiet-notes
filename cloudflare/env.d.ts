import type { CFR2Bucket } from './store'

/**
 * Minimal Worker bindings. No @cloudflare/workers-types dependency is needed
 * for typechecking; wrangler supplies the real bindings at runtime.
 *
 * R2 conditional writes (`put(key, value, { onlyIf })`) are part of the
 * current Workers R2 binding API; the local `CFR2PutOptions`/`CFR2Conditional`
 * declaration in store.ts mirrors it (docs linked there). Requires an R2
 * binding in Workers (wrangler 4.x / compatibility_date 2026-12-03).
 */
export interface Env {
  /** Optional R2 binding (wrangler.toml [[r2_buckets]] binding = "BUCKET"). */
  BUCKET?: CFR2Bucket
  /** Workers static assets binding declared under [assets] in wrangler.toml. */
  ASSETS?: { fetch(request: Request): Promise<Response> }
  /** Node server's password variable (preferred): npx wrangler secret put NOTES_PASSWORD */
  NOTES_PASSWORD?: string
  /** Aliases accepted by the Worker. */
  NOTE_PASSWORD?: string
  /** Alternative secret name accepted for the same password. */
  AUTH_SECRET?: string

  /** Qiniu Kodo backend (used when no R2 binding is present). */
  QINIU_ACCESS_KEY?: string
  QINIU_SECRET_KEY?: string
  /** Kodo bucket name (native batch API). */
  QINIU_BUCKET?: string
  /** Optional S3 space name when it differs from the bucket name. */
  QINIU_S3_BUCKET?: string
  /** Region id for the S3 endpoint, e.g. cn-east-1 (default). */
  QINIU_REGION?: string
  /** Explicit endpoint override (tests / CNAME). */
  QINIU_ENDPOINT?: string
  /** Batch endpoint override for local mock tests. */
  QINIU_BATCH_ENDPOINT?: string
  /** Trash retention in days; "0" disables the cron cleanup. */
  TRASH_RETENTION_DAYS?: string
}

/** Minimal Workers runtime types, so cloudflare/ can be typechecked. */
export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void
  passThroughOnException(): void
}

export interface ScheduledEvent {
  cron: string
  scheduledTime: number
}
