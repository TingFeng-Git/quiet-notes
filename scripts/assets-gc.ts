/** Orphan asset GC CLI: dry-run by default; --apply requires --yes to delete. */
import { parseArgs } from 'node:util'
import { runAssetGc, type AssetGcReport } from '../server/assetsGc'
import { loadConfig } from '../server/config'
import { qiniuStoreFromEnv } from '../server/qiniu'
import { FileStore } from '../server/store'
import type { NoteStore } from '../shared/types'

const DEFAULT_GRACE_DAYS = 30

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

function formatDate(mtime: number): string {
  return new Date(mtime).toISOString().slice(0, 10)
}

/** Parse an optional non-negative integer flag; undefined means "use the default". */
function readCount(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--${name} 需要非负整数，收到: ${raw}`)
  }
  return value
}

interface PrintOptions {
  applied: boolean
  json: boolean
  verbose: boolean
  graceDays: number
}

function printReport(report: AssetGcReport, options: PrintOptions): void {
  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    const lines = [
      `扫描笔记: ${report.scannedNotes} 篇`,
      `资产总数: ${report.totalAssets} 个（${formatBytes(report.totalBytes)}）`,
      `被引用: ${report.referencedAssets} 个`,
      `孤儿: ${report.orphanAssets} 个`,
      `超过 ${options.graceDays} 天宽限期: ${report.eligibleAssets} 个（${formatBytes(report.reclaimableBytes)}）`,
    ]
    if (options.applied) {
      lines.push(`已删除: ${report.deletedAssets} 个（${formatBytes(report.deletedBytes)}）`)
    }
    if (report.candidates.length > 0) {
      lines.push('', '候选附件（按大小倒序）:')
      for (const candidate of report.candidates) {
        lines.push(
          `  ${candidate.path}  ${formatBytes(candidate.size)}  ${formatDate(candidate.mtime)}  引用 ${candidate.referencedBy.length}`,
        )
        if (options.verbose) {
          for (const note of candidate.referencedBy) lines.push(`    - ${note}`)
        }
      }
    }
    console.log(lines.join('\n'))
  }

  if (report.errors.length > 0) {
    console.error(`错误:\n${report.errors.map((error) => `  ${error}`).join('\n')}`)
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      apply: { type: 'boolean' },
      yes: { type: 'boolean' },
      'grace-days': { type: 'string' },
      'max-deletes': { type: 'string' },
      json: { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  })

  const config = loadConfig()
  // Maintenance must not create a seed note in an otherwise empty vault.
  const store: NoteStore = qiniuStoreFromEnv() ?? new FileStore(config.vaultPath, { seed: false })
  const apply = values.apply === true
  const json = values.json === true
  const verbose = values.verbose === true
  const graceDays =
    readCount(values['grace-days'], 'grace-days') ??
    (config.assetGcDays > 0 ? config.assetGcDays : DEFAULT_GRACE_DAYS)
  const maxDeletes = readCount(values['max-deletes'], 'max-deletes') ?? config.assetGcMaxDeletes

  if (!apply) {
    const report = await runAssetGc(store, { graceDays, dryRun: true, maxDeletes })
    printReport(report, { applied: false, json, verbose, graceDays })
    return report.errors.length > 0 ? 1 : 0
  }

  if (values.yes !== true) {
    const report = await runAssetGc(store, { graceDays, dryRun: true, maxDeletes })
    printReport(report, { applied: false, json, verbose, graceDays })
    if (report.errors.length > 0) return 2
    if (report.eligibleAssets === 0) return 0
    console.error(
      `将删除 ${report.eligibleAssets} 个附件（${formatBytes(report.reclaimableBytes)}）。确认无误请追加 --yes 重新执行。`,
    )
    return 2
  }

  const report = await runAssetGc(store, { graceDays, dryRun: false, maxDeletes })
  printReport(report, { applied: true, json, verbose, graceDays })
  return report.errors.length > 0 ? 1 : 0
}

try {
  process.exitCode = await main()
} catch (err) {
  console.error('附件清理失败:', err instanceof Error ? err.message : err)
  process.exitCode = 1
}
