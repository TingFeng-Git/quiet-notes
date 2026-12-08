/** Shared API contract between the web client and the server (and future Cloudflare Worker). */

export type EntryKind = 'note' | 'folder'

export interface Entry {
  /** Vault-relative path, always '/' separated, e.g. "工作/周报.md". Folders have no trailing slash. */
  path: string
  kind: EntryKind
  /** SHA-256 of the note content; empty string for folders. */
  version: string
  /** Unix milliseconds. */
  mtime: number
  /** Content length in bytes; 0 for folders. */
  size: number
}

export interface NotePayload {
  path: string
  content: string
  version: string
  mtime: number
}

export interface AssetUpload {
  /** File name, e.g. "2026-12-03-abc.png". Must be a simple name, no slashes. */
  name: string
  /** Base64 encoded bytes. */
  data: string
  mime: string
}

export interface AssetInfo {
  /** Vault-relative path, e.g. ".assets/2026-12-03-abc.png". */
  path: string
  /** Content length in bytes. */
  size: number
  /** Unix milliseconds. */
  mtime: number
}

export interface SyncRequest {
  path: string
  content: string
  /** Version the client based its edit on. Use '' only when creating a new note. */
  baseVersion: string
  assets?: AssetUpload[]
}

export interface SyncConflict {
  error: 'conflict'
  current: NotePayload
}

export interface SyncSuccess {
  note: NotePayload
  /** Vault-relative URLs of stored assets, e.g. ".assets/xxx.png". */
  assets: string[]
}

export type SyncResponse = SyncSuccess | SyncConflict

export interface CreateRequest {
  path: string
  content?: string
}

export interface MoveRequest {
  from: string
  to: string
}

export interface TreeResponse {
  entries: Entry[]
}

export interface HealthResponse {
  ok: boolean
  version: string
}

export interface LoginRequest {
  password: string
}

export interface LoginResponse {
  token: string
}

export interface ApiError {
  error: string
  message?: string
}

/** Minimal storage interface implemented by the filesystem server and by the future R2 worker. */
export interface NoteStore {
  list(): Promise<Entry[]>
  read(path: string): Promise<NotePayload | null>
  write(req: SyncRequest): Promise<SyncResponse>
  create(req: CreateRequest): Promise<Entry>
  mkdir(path: string): Promise<Entry>
  move(req: MoveRequest): Promise<void>
  remove(path: string, purge: boolean): Promise<void>
  putAsset(asset: AssetUpload): Promise<string>
  readAsset(name: string): Promise<{ data: Uint8Array; mime: string } | null>
  listAssets(): Promise<AssetInfo[]>
  /** Idempotent: paths whose objects are already gone count as deleted. */
  deleteAssets(paths: string[]): Promise<void>
  /** Liveness probe for the backing storage; optional for minimal fakes. */
  ping?(): Promise<void>
}

export const API_VERSION = '1'
export const MAX_NOTE_BYTES = 4 * 1024 * 1024
export const MAX_ASSET_BYTES = 8 * 1024 * 1024
