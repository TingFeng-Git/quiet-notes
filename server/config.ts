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
}

function readPort(raw: string | undefined): number {
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : 3000
}

function readRetentionDays(raw: string | undefined): number {
  if (raw === undefined || !raw.trim()) return 30
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : 30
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
    trashRetentionDays: readRetentionDays(env.TRASH_RETENTION_DAYS),
  }
}
