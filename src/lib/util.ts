import type { AssetUpload } from '@shared/types'

/** Mime types accepted by the server's asset endpoint. */
const ASSET_TYPES: Record<string, { ext: string; mime: string }> = {
  png: { ext: 'png', mime: 'image/png' },
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  jpg: { ext: 'jpg', mime: 'image/jpeg' },
  gif: { ext: 'gif', mime: 'image/gif' },
  webp: { ext: 'webp', mime: 'image/webp' },
  svg: { ext: 'svg', mime: 'image/svg+xml' },
  'svg+xml': { ext: 'svg', mime: 'image/svg+xml' },
}

/** Safe, extension-correct file name for a server-side asset. */
export function sanitizeAssetName(raw: string, ext: string): string {
  const base = raw
    .replace(/\\/g, '-')
    .replace(/\//g, '-')
    .replace(/\.\./g, '-')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return `${base || 'asset'}.${ext}`
}

export function fileToDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * Pull data URLs out of markdown so they can be uploaded only on an explicit save.
 * `placeholders[i]` corresponds to `assets[i]` and is replaced with the URL
 * returned by the server once the sync succeeds.
 */
export function extractAssets(markdown: string): {
  content: string
  assets: AssetUpload[]
  placeholders: string[]
  /** Original data URLs, parallel to `placeholders`, so the saved result can be mapped back onto editor content that still holds the data URLs. */
  dataUrls: string[]
} {
  const assets: AssetUpload[] = []
  const placeholders: string[] = []
  const dataUrls: string[] = []
  const used = new Set<string>()
  const content = markdown.replace(
    /data:image\/([a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)/g,
    (match, rawType: string, data: string) => {
      const type = ASSET_TYPES[rawType.toLowerCase()]
      if (!type) return match
      let name = ''
      do {
        name = sanitizeAssetName(
          `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          type.ext,
        )
      } while (used.has(name))
      used.add(name)
      placeholders.push(`.assets/${name}`)
      dataUrls.push(match)
      assets.push({ name, data: data.replace(/\s+/g, ''), mime: type.mime })
      return placeholders[placeholders.length - 1]
    },
  )
  return { content, assets, placeholders, dataUrls }
}

export function downloadText(filename: string, text: string, mime = 'text/markdown;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function fromCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code)
  } catch {
    return ' '
  }
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  }
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_m, dec: string) => fromCodePoint(parseInt(dec, 10)))
    .replace(/&(nbsp|amp|lt|gt|quot|apos);/gi, (_m, name: string) => named[name.toLowerCase()] ?? ' ')
}

export function excerpt(content: string, max = 110, title?: string): string {
  let source = decodeEntities(content)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  // GitHub Alert markers and legacy escaped markers are metadata, not preview text.
  source = source
    .split('\n')
    .filter((line) => !/^\s*>?\s*\\?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.test(line))
    .join('\n')
  if (title) {
    // Body often starts with the same H1 as the file name; don't repeat it.
    const firstLine = source.split('\n', 1)[0].trim()
    if (firstLine === `# ${title}` || firstLine === `#${title}`) {
      const breakAt = source.indexOf('\n')
      source = breakAt < 0 ? '' : source.slice(breakAt + 1)
    }
  }
  const text = source
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[\s>#\-*+`|]+/gm, ' ')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? (text.length > max ? `${text.slice(0, max)}…` : text) : '空白笔记，点击开始书写。'
}

export function formatTime(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return `${sameYear ? '' : `${d.getFullYear()}/`}${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

export function shiftPath(path: string, oldFolder: string, newFolder: string): string {
  if (!path.startsWith(oldFolder)) return path
  const rest = oldFolder ? path.slice(oldFolder.length + 1) : path
  return newFolder ? `${newFolder}/${rest}` : rest
}
