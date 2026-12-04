/** Pure path helpers, safe to use in the browser and in Node/Workers. */

export const NOTE_EXT = '.md'
export const ASSETS_DIR = '.assets'
export const TRASH_DIR = '.trash'

/** Decode exactly one layer of percent-encoding. A bare '%' that is not a valid
 * escape sequence is legal in a file name (e.g. "100%.md"), so leave it alone;
 * a string mixing valid escapes with malformed ones is rejected. */
function decodeOnce(input: string): string {
  try {
    return decodeURIComponent(input)
  } catch {
    if (!/%[0-9a-fA-F]{2}/.test(input)) return input
    throw new Error('路径包含非法的百分号编码')
  }
}

/** Normalize a vault-relative path. Throws on traversal, absolute paths,
 * backslashes, malformed percent-encoding and empty paths. Decodes one layer
 * so encoded ".." segments cannot bypass the checks. */
export function normalizePath(input: string): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('路径不能为空')
  const raw = decodeOnce(input.trim())
  if (raw.includes('\\')) throw new Error('路径包含反斜杠')
  if (raw.startsWith('/')) throw new Error('路径必须是相对路径')
  const parts: string[] = []
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') throw new Error('路径不能包含 ..')
    if (part.includes('\0')) throw new Error('路径包含非法字符')
    parts.push(part)
  }
  if (!parts.length) throw new Error('路径不能为空')
  return parts.join('/')
}

export function isNotePath(path: string): boolean {
  return normalizePath(path).toLowerCase().endsWith(NOTE_EXT)
}

export function titleFromPath(path: string): string {
  const name = normalizePath(path).split('/').pop() || ''
  return name.slice(0, -NOTE_EXT.length) || name
}

export function parentPath(path: string): string {
  const parts = normalizePath(path).split('/')
  return parts.slice(0, -1).join('/')
}

export function notePath(folder: string, title: string): string {
  const safeTitle = sanitizeName(title) || '未命名'
  const base = folder ? `${normalizePath(folder)}/` : ''
  return `${base}${safeTitle}${NOTE_EXT}`
}

export function sanitizeName(name: string): string {
  return name
    .trim()
    .replace(/[\\/:*?"<>|\0]/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
}

/** Append " (2)", " (3)" ... until unique against the given set. */
export function uniquePath(path: string, existing: Set<string>): string {
  if (!existing.has(path)) return path
  const dot = path.toLowerCase().lastIndexOf(NOTE_EXT)
  const base = dot >= 0 ? path.slice(0, dot) : path
  const ext = dot >= 0 ? path.slice(dot) : ''
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base} (${i})${ext}`
    if (!existing.has(candidate)) return candidate
  }
  throw new Error('无法生成唯一文件名')
}

/** Build a nested folder tree from a flat entry list, for the sidebar. */
export interface TreeNode {
  path: string
  name: string
  children: TreeNode[]
  notes: import('./types').Entry[]
}

export function buildTree(entries: import('./types').Entry[]): TreeNode[] {
  const roots: TreeNode[] = []
  const folders = new Map<string, TreeNode>()
  const ensure = (path: string): TreeNode => {
    const found = folders.get(path)
    if (found) return found
    const slash = path.lastIndexOf('/')
    const parent = slash > -1 ? path.slice(0, slash) : ''
    const node: TreeNode = {
      path,
      name: slash > -1 ? path.slice(slash + 1) : path,
      children: [],
      notes: [],
    }
    folders.set(path, node)
    if (parent) ensure(parent).children.push(node)
    else roots.push(node)
    return node
  }
  for (const entry of entries) {
    if (entry.kind === 'folder') {
      if (entry.path && !entry.path.startsWith('.')) ensure(entry.path)
      continue
    }
    if (entry.path.startsWith('.')) continue
    const slash = entry.path.lastIndexOf('/')
    const parent = slash > -1 ? entry.path.slice(0, slash) : ''
    if (parent) ensure(parent).notes.push(entry)
    else {
      // Root notes go into a virtual folder.
      let root = folders.get('')
      if (!root) {
        root = { path: '', name: '全部笔记', children: [], notes: [] }
        folders.set('', root)
        roots.push(root)
      }
      root.notes.push(entry)
    }
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    nodes.forEach((n) => {
      n.notes.sort((a, b) => b.mtime - a.mtime)
      sort(n.children)
    })
  }
  sort(roots)
  return roots
}
