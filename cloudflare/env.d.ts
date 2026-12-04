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
  /** R2 bucket declared in wrangler.toml as [[r2_buckets]] binding = "BUCKET". */
  BUCKET: CFR2Bucket
  /** Workers static assets binding declared under [assets] in wrangler.toml. */
  ASSETS?: { fetch(request: Request): Promise<Response> }
  /** Node server's password variable (preferred): npx wrangler secret put NOTES_PASSWORD */
  NOTES_PASSWORD?: string
  /** Aliases accepted by the Worker. */
  NOTE_PASSWORD?: string
  /** Alternative secret name accepted for the same password. */
  AUTH_SECRET?: string
}
