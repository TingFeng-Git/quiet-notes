/**
 * HTTP client. All routes here are the assumed server contract; they are kept
 * in one place so a backend mismatch can be fixed without touching UI code.
 */
import type {
  CreateRequest,
  Entry,
  LoginResponse,
  MoveRequest,
  NotePayload,
  SyncConflict,
  SyncRequest,
  SyncResponse,
  TreeResponse,
} from '@shared/types'

export const TOKEN_KEY = 'quiet-notes.token'

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function messageOf(body: unknown, fallback: string): string {
  if (body && typeof body === 'object') {
    const b = body as { message?: unknown; error?: unknown }
    if (typeof b.message === 'string') return b.message
    if (typeof b.error === 'string') return b.error
  }
  return fallback
}

async function fetchWithTimeout(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    // AbortSignal.timeout stays linked to the response body stream, so the
    // deadline covers body downloads too, not just response headers.
    return await fetch(`/api${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new ApiError(0, '请求超时，请检查网络后重试')
    }
    throw new ApiError(0, '网络连接失败')
  }
}

async function throwForStatus(res: Response, token: string, fallback: string): Promise<never> {
  const body = await readBody(res)
  if (res.status === 401) {
    if (token) {
      clearToken()
      window.dispatchEvent(new Event('quiet-notes:unauthorized'))
    }
    throw new ApiError(401, messageOf(body, token ? '登录已过期，请重新输入密码' : '密码错误'))
  }
  throw new ApiError(res.status, messageOf(body, fallback))
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  const token = getToken()
  const headers = new Headers(init.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (init.body && typeof init.body === 'string') headers.set('Content-Type', 'application/json')

  const res = await fetchWithTimeout(path, { ...init, headers }, timeoutMs)
  if (!res.ok) await throwForStatus(res, token, `请求失败 (${res.status})`)
  return (await readBody(res)) as T
}

export const api = {
  login(password: string): Promise<LoginResponse> {
    return request<LoginResponse>('/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    })
  },

  getTree(): Promise<TreeResponse> {
    return request<TreeResponse>('/tree')
  },

  getNote(path: string): Promise<NotePayload> {
    return request<NotePayload>(`/note?path=${encodeURIComponent(path)}`)
  },

  /** 409 is a normal outcome here, so it is returned rather than thrown. */
  async sync(req: SyncRequest): Promise<SyncResponse> {
    const token = getToken()
    const headers = new Headers()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    headers.set('Content-Type', 'application/json')
    // Saves upload the full body (plus base64 assets); allow slow networks.
    const res = await fetchWithTimeout('/sync', { method: 'POST', headers, body: JSON.stringify(req) }, 120_000)
    if (res.status === 409) {
      const body = (await readBody(res)) as SyncResponse
      if (body && (body as SyncConflict).error === 'conflict') return body
      throw new ApiError(409, messageOf(body, '同步失败 (409)'))
    }
    if (!res.ok) await throwForStatus(res, token, `同步失败 (${res.status})`)
    return (await readBody(res)) as SyncResponse
  },

  create(req: CreateRequest): Promise<Entry> {
    return request<Entry>('/note', { method: 'POST', body: JSON.stringify(req) })
  },

  mkdir(path: string): Promise<Entry> {
    return request<Entry>('/folder', { method: 'POST', body: JSON.stringify({ path }) })
  },

  move(from: string, to: string): Promise<void> {
    const body: MoveRequest = { from, to }
    return request<void>('/move', { method: 'PATCH', body: JSON.stringify(body) })
  },

  remove(path: string, purge: boolean): Promise<void> {
    return request<void>(`/note?path=${encodeURIComponent(path)}&purge=${purge ? 'true' : 'false'}`, {
      method: 'DELETE',
    })
  },

  /** Download an asset as a Blob (for export); throws ApiError on failure. */
  async getAssetBlob(path: string): Promise<Blob> {
    const token = getToken()
    const headers = new Headers()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetchWithTimeout(`/asset?path=${encodeURIComponent(path)}`, { headers }, 60_000)
    if (!res.ok) await throwForStatus(res, token, `附件下载失败 (${res.status})`)
    return res.blob()
  },

  /** Asset URLs need the token as a query parameter (fetch() cannot set headers on <img>). */
  assetURL(path: string, token = getToken()): string {
    return `/api/asset?path=${encodeURIComponent(path)}&token=${encodeURIComponent(token)}`
  },
}
