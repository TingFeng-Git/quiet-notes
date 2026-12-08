/** Orphan asset GC: mark-and-sweep over the shared `.assets` media store. */
import { collectAssetRefs } from '../shared/assets'
import type { AssetInfo, Entry, NoteStore } from '../shared/types'

const DAY_MS = 24 * 60 * 60 * 1000
/** Notes read in parallel per batch; keeps load bounded without serializing. */
const READ_BATCH = 8
const DEFAULT_MAX_DELETES = 500

export interface AssetGcOptions {
  graceDays: number
  dryRun: boolean
  maxDeletes?: number
  now?: number
}

export interface AssetGcCandidate {
  path: string
  size: number
  mtime: number
  referencedBy: string[]
}

export interface AssetGcReport {
  scannedNotes: number
  totalAssets: number
  totalBytes: number
  referencedAssets: number
  orphanAssets: number
  eligibleAssets: number
  deletedAssets: number
  reclaimableBytes: number
  deletedBytes: number
  candidates: AssetGcCandidate[]
  errors: string[]
}

function emptyReport(): AssetGcReport {
  return {
    scannedNotes: 0,
    totalAssets: 0,
    totalBytes: 0,
    referencedAssets: 0,
    orphanAssets: 0,
    eligibleAssets: 0,
    deletedAssets: 0,
    reclaimableBytes: 0,
    deletedBytes: 0,
    candidates: [],
    errors: [],
  }
}

function sumBytes(items: Array<{ size: number }>): number {
  return items.reduce((total, item) => total + item.size, 0)
}

interface ScanOutcome {
  /** asset path -> notes that reference it */
  refs: Map<string, Set<string>>
  errors: string[]
}

/** Literal forms a reference may take in a note. The parser handles the common
 * Markdown/HTML shapes; this fallback also covers legal file names containing
 * spaces, quotes, "#", and percent-encoded paths, so a referenced asset is
 * never mistaken for an orphan. Over-matching only keeps files. */
function literalForms(path: string): string[] {
  const forms = new Set<string>([path])
  try {
    forms.add(encodeURIComponent(path))
  } catch {
    // Ignore malformed names; the raw form is still checked.
  }
  try {
    forms.add(encodeURI(path))
  } catch {
    // Ignore malformed names; the raw form is still checked.
  }
  forms.add(path.replace(/\//g, '%2F'))
  return [...forms]
}

/** Read every note and index asset references. Any failure aborts the run. */
async function scanRefs(
  store: NoteStore,
  notes: Entry[],
  assets?: AssetInfo[],
): Promise<ScanOutcome> {
  const refs = new Map<string, Set<string>>()
  const errors: string[] = []
  // Assets not yet matched by the parser or a literal check. Once matched,
  // there is no need to keep scanning for them.
  const pending = new Map<string, string[]>()
  for (const asset of assets ?? []) pending.set(asset.path, literalForms(asset.path))

  const mark = (assetPath: string, notePath: string): void => {
    const owners = refs.get(assetPath)
    if (owners) owners.add(notePath)
    else refs.set(assetPath, new Set([notePath]))
    pending.delete(assetPath)
  }

  for (let start = 0; start < notes.length; start += READ_BATCH) {
    const batch = notes.slice(start, start + READ_BATCH)
    const results = await Promise.all(
      batch.map(async (entry) => {
        try {
          const note = await store.read(entry.path)
          if (!note) {
            return { path: entry.path, content: '', refs: null, error: '笔记不存在' }
          }
          return {
            path: entry.path,
            content: note.content,
            refs: collectAssetRefs(note.content),
            error: '',
          }
        } catch (err) {
          return {
            path: entry.path,
            content: '',
            refs: null,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      }),
    )
    for (const result of results) {
      if (!result.refs) {
        errors.push(`读取笔记失败: ${result.path} (${result.error})`)
        continue
      }
      for (const asset of result.refs) mark(asset, result.path)
      if (pending.size === 0) continue
      for (const [assetPath, forms] of pending) {
        if (forms.some((form) => result.content.includes(form))) {
          mark(assetPath, result.path)
        }
      }
    }
  }

  return { refs, errors }
}

/** Delete assets that no note references and that are older than the grace window.
 * Never throws: maintenance errors are recorded in the report instead. */
export async function runAssetGc(store: NoteStore, options: AssetGcOptions): Promise<AssetGcReport> {
  const report = emptyReport()
  try {
    // Deletion is irreversible: never allow a zero-day window when applying.
    if (!options.dryRun && !(options.graceDays >= 1)) {
      report.errors.push('执行删除需要至少 1 天宽限期')
      return report
    }
    const graceDays = Number.isFinite(options.graceDays) ? Math.max(0, options.graceDays) : 0

    const assets = await store.listAssets()
    report.totalAssets = assets.length
    report.totalBytes = sumBytes(assets)

    const entries = await store.list()
    const notes = entries.filter((entry) => entry.kind === 'note')
    report.scannedNotes = notes.length
    if (notes.length === 0) {
      report.errors.push('没有扫描到任何笔记，已中止')
      return report
    }

    const firstScan = await scanRefs(store, notes, assets)
    if (firstScan.errors.length > 0) {
      report.errors.push(...firstScan.errors)
      return report
    }

    const now = options.now ?? Date.now()
    const graceMs = graceDays * DAY_MS
    const eligible: AssetGcCandidate[] = []
    for (const asset of assets) {
      const owners = firstScan.refs.get(asset.path)
      if (owners && owners.size > 0) {
        report.referencedAssets++
        continue
      }
      report.orphanAssets++
      // With graceDays 0 this only accepts assets whose mtime is not in the future.
      if (now - asset.mtime >= graceMs) {
        eligible.push({ path: asset.path, size: asset.size, mtime: asset.mtime, referencedBy: [] })
      }
    }
    eligible.sort((a, b) => b.size - a.size)
    report.candidates = eligible
    report.eligibleAssets = eligible.length
    report.reclaimableBytes = sumBytes(eligible)

    if (options.dryRun || eligible.length === 0) return report

    // Re-list and re-scan before deleting: a note created after the first
    // scan may already reference an asset that looked orphaned.
    const secondEntries = await store.list()
    const secondNotes = secondEntries.filter((entry) => entry.kind === 'note')
    if (secondNotes.length === 0) {
      report.errors.push('二次扫描没有读到任何笔记，已中止')
      return report
    }
    const secondScan = await scanRefs(store, secondNotes, assets)
    if (secondScan.errors.length > 0) {
      report.errors.push(...secondScan.errors)
      return report
    }
    const fresh = eligible.filter((candidate) => !secondScan.refs.has(candidate.path))
    report.candidates = fresh
    report.eligibleAssets = fresh.length
    report.reclaimableBytes = sumBytes(fresh)

    const requested = options.maxDeletes
    const limit =
      requested !== undefined && Number.isInteger(requested) && requested >= 0
        ? requested
        : DEFAULT_MAX_DELETES
    const toDelete = fresh.slice(0, limit)
    if (toDelete.length === 0) return report

    await store.deleteAssets(toDelete.map((candidate) => candidate.path))
    report.deletedAssets = toDelete.length
    report.deletedBytes = sumBytes(toDelete)
    return report
  } catch (err) {
    report.errors.push(err instanceof Error ? err.message : String(err))
    return report
  }
}
