/** Server configuration, read once at startup from environment variables. */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

export interface Config {
  password: string
  vaultPath: string
  port: number
  host: string
  isProduction: boolean
  /** Days to keep trashed files before automatic deletion; 0 disables it. */
  trashRetentionDays: number
  /** Grace period in days before an unreferenced asset may be deleted; 0 disables scheduled GC. */
  assetGcDays: number
  /** Upper bound on assets deleted per GC run. */
  assetGcMaxDeletes: number
}

function readPort(raw: string | undefined): number {
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : 3000
}

/** Read a non-negative integer (days or counts); invalid values fall back. */
function readCount(raw: string | undefined, fallback: number): number {
  if (raw === undefined || !raw.trim()) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProduction = env.NODE_ENV === 'production'
  const password = env.NOTES_PASSWORD?.trim() || ''
  if (!password && isProduction) {
    // Never fall back to a well-known default password in production.
    throw new Error('NOTES_PASSWORD is required in production')
  }
  const effectivePassword = password || 'quietnotes'
  const vaultPath = resolve(env.VAULT_PATH || '/data/workspace/mynotes-vault')
  const host = env.HOST || '0.0.0.0'
  const port = readPort(env.PORT)

  // The vault must exist before the store starts scanning it.
  mkdirSync(vaultPath, { recursive: true })

  return {
    password: effectivePassword,
    vaultPath,
    port,
    host,
    isProduction,
    trashRetentionDays: readCount(env.TRASH_RETENTION_DAYS, 30),
    assetGcDays: readCount(env.ASSET_GC_DAYS, 0),
    assetGcMaxDeletes: readCount(env.ASSET_GC_MAX_DELETES, 500),
  }
}
