import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { FolderPlus, Menu, Plus, X } from 'lucide-react'
import { notePath, parentPath, sanitizeName, titleFromPath, uniquePath } from '@shared/paths'
import type { Entry, NotePayload, SyncSuccess } from '@shared/types'
import { api, clearToken, getToken, setToken, ApiError } from './lib/api'
import {
  dropNote,
  getMeta,
  getTrashOrigins,
  loadNotes,
  putNote,
  putNotes,
  removeMeta,
  setMeta,
  type NoteRecord,
} from './lib/db'
import { downloadText, extractAssets, formatTime, isComposing, shiftPath } from './lib/util'
import { clampEditorFontSize, EDITOR_FONT_DEFAULT, EDITOR_FONT_KEY } from './lib/editorFontSize'
import { applyAssetPlaceholders, mergeAfterSave, replacePairs } from './lib/syncMerge'
import { useTheme } from './hooks/useTheme'
import { useToast } from './hooks/useToast'
import { Login } from './components/Login'
import { Sidebar } from './components/Sidebar'
import { NoteList } from './components/NoteList'
import { EditorSkeleton, EmptyEditor } from './components/EditorFallbacks'
import { ConflictDialog } from './components/ConflictDialog'
import { TrashView } from './components/TrashView'
import type { FocusMode, SyncState } from './types'

// Milkdown/Crepe is only needed once a note is opened.
const EditorPane = lazy(() => import('./components/EditorPane').then((m) => ({ default: m.EditorPane })))
const SearchDialog = lazy(() => import('./components/SearchDialog').then((m) => ({ default: m.SearchDialog })))

interface ConflictState {
  mine: NoteRecord
  theirs: NotePayload
}

export default function App() {
  const [token, setTokenState] = useState(getToken)
  const [notes, setNotes] = useState<NoteRecord[]>([])
  const [entries, setEntries] = useState<Entry[]>([])
  const [origins, setOrigins] = useState<Record<string, string>>({})
  const [loaded, setLoaded] = useState(false)
  const [folder, setFolder] = useState('')
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [sort, setSort] = useState<'name' | 'mtime'>('mtime')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [pane, setPane] = useState<'list' | 'editor'>('list')
  const [searchOpen, setSearchOpen] = useState(false)
  const [createKind, setCreateKind] = useState<'note' | 'folder' | null>(null)
  const [renameTarget, setRenameTarget] = useState<string | null>(null)
  const [fieldValue, setFieldValue] = useState('')
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [dismissedConflict, setDismissedConflict] = useState<ConflictState | null>(null)
  const dismissedConflictRef = useRef<ConflictState | null>(null)
  const [syncingSet, setSyncingSet] = useState<Set<string>>(() => new Set())
  const [remoteSet, setRemoteSet] = useState<Set<string>>(() => new Set())
  const [bumps, setBumps] = useState<Record<string, number>>({})
  const { toast, notify, dismissToast } = useToast()
  const { theme, setTheme, mode, setMode } = useTheme()
  const [modes, setModes] = useState<FocusMode>({ focus: false, typewriter: false, paragraph: false })
  const [editorFontSize, setEditorFontSize] = useState<number>(() => {
    try {
      return clampEditorFontSize(localStorage.getItem(EDITOR_FONT_KEY))
    } catch {
      return EDITOR_FONT_DEFAULT
    }
  })

  useEffect(() => {
    document.documentElement.style.setProperty('--editor-font-size', `${editorFontSize}px`)
    try {
      localStorage.setItem(EDITOR_FONT_KEY, String(editorFontSize))
    } catch { /* storage disabled */ }
  }, [editorFontSize])

  const notesRef = useRef(notes)
  const entriesRef = useRef(entries)
  const tokenRef = useRef(token)
  const selectedRef = useRef(selectedPath)
  const originsRef = useRef(origins)
  const dirtyPathsRef = useRef<Set<string>>(new Set())
  const checkpointRef = useRef<number | null>(null)
  const syncingRef = useRef<Set<string>>(new Set())
  const treeBusyRef = useRef(false)
  notesRef.current = notes
  entriesRef.current = entries
  tokenRef.current = token
  selectedRef.current = selectedPath
  originsRef.current = origins
  dismissedConflictRef.current = dismissedConflict

  function replaceNote(note: NoteRecord) {
    setNotes((prev) => {
      const next = prev.map((n) => (n.path === note.path ? note : n))
      notesRef.current = next
      return next
    })
  }

  function replaceEntries(updater: (prev: Entry[]) => Entry[]) {
    setEntries((prev) => {
      const next = updater(prev)
      entriesRef.current = next
      return next
    })
  }

  function bumpContent(path: string) {
    setBumps((prev) => ({ ...prev, [path]: (prev[path] || 0) + 1 }))
  }

  /* ---------- local checkpoint ---------- */

  function flushCheckpoint(only?: string[]) {
    if (!only) {
      if (checkpointRef.current) {
        window.clearTimeout(checkpointRef.current)
        checkpointRef.current = null
      }
      const records = notesRef.current.filter((n) => dirtyPathsRef.current.has(n.path))
      dirtyPathsRef.current.clear()
      if (records.length) void putNotes(records)
      return
    }
    only.forEach((p) => dirtyPathsRef.current.delete(p))
    if (dirtyPathsRef.current.size === 0 && checkpointRef.current) {
      window.clearTimeout(checkpointRef.current)
      checkpointRef.current = null
    }
    const records = notesRef.current.filter((n) => only.includes(n.path))
    if (records.length) void putNotes(records)
  }

  function scheduleCheckpoint(path: string) {
    dirtyPathsRef.current.add(path)
    if (checkpointRef.current == null) {
      checkpointRef.current = window.setTimeout(() => flushCheckpoint(), 4000)
    }
  }

  /* ---------- boot / tree diff ---------- */

  useEffect(() => {
    let alive = true
    void Promise.all([loadNotes(), getMeta<Entry[]>('entries', []), getTrashOrigins()]).then(([n, e, o]) => {
      if (!alive) return
      notesRef.current = n
      entriesRef.current = e
      setNotes(n)
      setEntries(e)
      setOrigins(o)
      setLoaded(true)
    })
    return () => { alive = false }
  }, [])

  async function refreshTree() {
    if (!tokenRef.current || treeBusyRef.current || document.hidden) return
    treeBusyRef.current = true
    try {
      const tree = await api.getTree()
      entriesRef.current = tree.entries
      setEntries(tree.entries)
      void setMeta('entries', tree.entries)

      const remoteNotes = tree.entries.filter((e) => e.kind === 'note' && !e.path.startsWith('.'))
      const remotePaths = new Set(remoteNotes.map((e) => e.path))
      const localByPath = new Map(notesRef.current.map((n) => [n.path, n]))

      const toFetch: Entry[] = []
      const changed = new Set<string>()
      for (const entry of remoteNotes) {
        const local = localByPath.get(entry.path)
        if (!local || (!local.dirty && !local.pending && local.version !== entry.version)) {
          toFetch.push(entry)
        } else if ((local.dirty || local.pending) && local.version !== entry.version) {
          changed.add(entry.path)
        }
      }

      // Reconcile remote deletions: a locally clean, synced note that no
      // longer exists remotely was deleted (or renamed away) on another
      // device — drop the local copy instead of resurrecting it on save.
      const removedLocal = remotePaths.size === 0 ? [] : notesRef.current.filter(
        (n) => !n.path.startsWith('.') && n.version !== '' && !n.dirty && !n.pending
          && !syncingRef.current.has(n.path) && !remotePaths.has(n.path),
      )
      if (removedLocal.length) {
        const removedPaths = new Set(removedLocal.map((n) => n.path))
        notesRef.current = notesRef.current.filter((n) => !removedPaths.has(n.path))
        setNotes(notesRef.current)
        for (const n of removedLocal) await dropNote(n.path)
      }

      // Fetch changed notes with bounded concurrency instead of one-by-one.
      const incoming: NoteRecord[] = []
      for (let i = 0; i < toFetch.length; i += 4) {
        const chunk = toFetch.slice(i, i + 4)
        const fetched = await Promise.all(chunk.map(async (entry) => {
          const payload = await api.getNote(entry.path)
          return {
            path: payload.path,
            content: payload.content,
            version: payload.version,
            mtime: payload.mtime,
            dirty: 0,
            pending: 0,
            updatedAt: Date.now(),
          } satisfies NoteRecord
        }))
        incoming.push(...fetched)
      }
      if (incoming.length) {
        const map = new Map(notesRef.current.map((n) => [n.path, n]))
        incoming.forEach((n) => map.set(n.path, n))
        const next = [...map.values()]
        notesRef.current = next
        setNotes(next)
        await putNotes(incoming)
        incoming.forEach((n) => bumpContent(n.path))
      }
      setRemoteSet(changed)
    } catch (err) {
      if (err instanceof ApiError && err.status !== 401) notify('拉取目录失败，本地缓存仍可使用')
    } finally {
      treeBusyRef.current = false
    }
  }

  useEffect(() => {
    if (token && loaded) void refreshTree()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, loaded])

  useEffect(() => {
    const onUnauthorized = () => {
      clearToken()
      setTokenState('')
      setNotes([])
      setEntries([])
      notify('登录已过期，请重新输入密码')
    }
    const onVisibility = () => { if (!document.hidden && tokenRef.current) void refreshTree() }
    const onOnline = () => { void flushPending() }
    window.addEventListener('quiet-notes:unauthorized', onUnauthorized)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('quiet-notes:unauthorized', onUnauthorized)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------- save & sync ---------- */

  function handleChange(path: string, markdown: string) {
    const current = notesRef.current.find((n) => n.path === path)
    if (!current || current.content === markdown) return
    const next: NoteRecord = {
      ...current,
      content: markdown,
      dirty: 1,
      pending: current.pending || (navigator.onLine ? 0 : 1),
      mtime: Date.now(),
      updatedAt: Date.now(),
    }
    replaceNote(next)
    scheduleCheckpoint(path)
  }

  async function saveNote(path: string) {
    const note = notesRef.current.find((n) => n.path === path)
    if (!note || syncingRef.current.has(path)) return
    // A dismissed conflict must be resolved explicitly; a plain save would
    // silently overwrite the cloud version it already rebased onto. Check
    // the ref (not state) so stale closures in long-lived event handlers
    // still see it, and refresh `mine` so typing after dismissal is kept.
    const dismissed = dismissedConflictRef.current
    if (dismissed && dismissed.mine.path === path) {
      setConflict({ mine: note, theirs: dismissed.theirs })
      setDismissedConflict(null)
      notify('请先处理同步冲突，再保存')
      return
    }
    flushCheckpoint([path])

    if (!navigator.onLine) {
      replaceNote({ ...note, dirty: 1, pending: 1, updatedAt: Date.now() })
      void putNote(notesRef.current.find((n) => n.path === path)!)
      notify('已存到本地，联网后会自动同步')
      return
    }

    syncingRef.current.add(path)
    setSyncingSet(new Set(syncingRef.current))
    try {
      const { content, assets, placeholders, dataUrls } = extractAssets(note.content)
      const res = await api.sync({
        path,
        content,
        baseVersion: note.version,
        assets: assets.length ? assets : undefined,
      })

      if ('error' in res && res.error === 'conflict') {
        const theirs = res.current
        const stamp = formatTime(Date.now()).replace(/[/: ]/g, '-')
        const allPaths = new Set([
          ...entriesRef.current.map((e) => e.path),
          ...notesRef.current.map((n) => n.path),
        ])
        const copyPath = uniquePath(notePath(parentPath(path), `${titleFromPath(path)} (冲突 ${stamp})`), allPaths)
        // The copy exists only locally until the user saves it as a new
        // note: version '' + dirty keeps refreshTree's remote-deletion
        // reconciliation from ever dropping this sole preserved copy.
        const copy: NoteRecord = {
          path: copyPath,
          content: theirs.content,
          version: '',
          mtime: theirs.mtime,
          dirty: 1,
          pending: navigator.onLine ? 0 : 1,
          updatedAt: Date.now(),
        }
        await putNote(copy)
        replaceEntries((prev) => [...prev, {
          path: copyPath, kind: 'note', version: copy.version, mtime: copy.mtime, size: copy.content.length,
        }])
        void setMeta('entries', entriesRef.current)
        setNotes((prev) => [...prev, copy])
        notesRef.current = [...notesRef.current, copy]
        // Rebase so "keep mine" can be pushed without another 409. Use the
        // latest local record so keystrokes made during the request survive.
        const latestNow = notesRef.current.find((n) => n.path === path) ?? note
        replaceNote({ ...latestNow, version: theirs.version, dirty: 1, pending: 0, updatedAt: Date.now() })
        setConflict({ mine: latestNow, theirs })
        notify('检测到冲突，云端版本已另存为本地副本')
        return
      }

      const success = res as SyncSuccess
      const finalContent = applyAssetPlaceholders(content, placeholders, success.assets)
      // Re-read the live record: the user may have kept typing while the
      // request was in flight, and that newer content must not be clobbered.
      const latestNow = notesRef.current.find((n) => n.path === path) ?? note
      // Editor content holds data URLs, not the .assets/ placeholders used
      // in the sent payload — map by data URL so the note converges clean.
      const mappedLatest = replacePairs(latestNow.content, dataUrls, success.assets)
      const saved = mergeAfterSave(
        { ...latestNow, content: mappedLatest },
        finalContent,
        success.note.version,
        success.note.mtime,
      )
      replaceNote(saved)
      await putNote(saved)
      if (mappedLatest !== latestNow.content) bumpContent(path)
      replaceEntries((prev) => prev.map((e) => e.path === path
        ? { ...e, version: saved.version, mtime: saved.mtime }
        : e))
      void setMeta('entries', entriesRef.current)
      setRemoteSet((prev) => {
        const next = new Set(prev)
        next.delete(path)
        return next
      })
      notify(saved.dirty ? '已同步到云端，之后的修改仍未保存' : '已同步')
    } catch (err) {
      if (!navigator.onLine) {
        const latest = notesRef.current.find((n) => n.path === path)
        if (latest) {
          replaceNote({ ...latest, dirty: 1, pending: 1 })
          void putNote(notesRef.current.find((n) => n.path === path)!)
        }
        notify('当前离线，已标记待同步')
      } else {
        notify(err instanceof Error ? err.message : '同步失败')
      }
    } finally {
      syncingRef.current.delete(path)
      setSyncingSet(new Set(syncingRef.current))
    }
  }

  async function flushPending() {
    if (!navigator.onLine || !tokenRef.current) return
    const pending = notesRef.current.filter((n) => n.pending || n.dirty).map((n) => n.path)
    for (const path of pending) await saveNote(path)
  }

  async function resolveConflict(choice: 'mine' | 'cloud' | 'merge', merged?: string) {
    if (!conflict) return
    setDismissedConflict(null)
    const { theirs } = conflict
    const path = conflict.mine.path
    // Rebuild from the live record: typing after the conflict was dismissed
    // must survive resolution (the snapshot in `conflict.mine` may be stale).
    const mine: NoteRecord = notesRef.current.find((n) => n.path === path)
      ? { ...notesRef.current.find((n) => n.path === path)!, version: theirs.version }
      : conflict.mine
    if (choice === 'cloud') {
      const next: NoteRecord = {
        ...mine,
        content: theirs.content,
        version: theirs.version,
        mtime: theirs.mtime,
        dirty: 0,
        pending: 0,
        updatedAt: Date.now(),
      }
      replaceNote(next)
      await putNote(next)
      bumpContent(path)
      setRemoteSet((prev) => { const s = new Set(prev); s.delete(path); return s })
    } else {
      const content = choice === 'mine' ? mine.content : (merged ?? mine.content)
      const next: NoteRecord = {
        ...mine, content, version: theirs.version, dirty: 1, pending: 0, updatedAt: Date.now(),
      }
      replaceNote(next)
      await putNote(next)
      bumpContent(path)
      setConflict(null)
      await saveNote(path)
      return
    }
    setConflict(null)
  }

  /* ---------- create / rename / delete ---------- */

  function openCreate(kind: 'note' | 'folder') {
    setFieldValue('')
    setCreateKind(kind)
  }

  async function createItem() {
    const name = sanitizeName(fieldValue)
    const kind = createKind
    setCreateKind(null)
    if (!name || !kind) return

    if (kind === 'note') {
      const all = new Set([...entriesRef.current.map((e) => e.path), ...notesRef.current.map((n) => n.path)])
      const path = uniquePath(notePath(folder, name), all)
      const record: NoteRecord = {
        path, content: '', version: '', mtime: Date.now(),
        dirty: 1, pending: navigator.onLine ? 0 : 1, updatedAt: Date.now(),
      }
      notesRef.current = [...notesRef.current, record]
      setNotes(notesRef.current)
      void putNote(record)
      replaceEntries((prev) => [...prev, {
        path, kind: 'note', version: '', mtime: record.mtime, size: 0,
      }])
      setSelectedPath(path)
      setTrashOpen(false)
      setPane('editor')
      notify('新笔记已创建，写入本地')
      return
    }

    const path = folder ? `${folder}/${name}` : name
    try {
      await api.mkdir(path)
      replaceEntries((prev) => prev.some((e) => e.path === path && e.kind === 'folder')
        ? prev : [...prev, { path, kind: 'folder', version: '', mtime: Date.now(), size: 0 }])
      void setMeta('entries', entriesRef.current)
      setFolder(path)
      setPane('list')
      notify('文件夹已创建')
    } catch (err) {
      notify(err instanceof Error ? err.message : '创建文件夹失败')
    }
  }

  async function renameItem() {
    const from = renameTarget
    const name = sanitizeName(fieldValue)
    setRenameTarget(null)
    if (!from || !name) return
    const isFolder = entriesRef.current.find((e) => e.path === from)?.kind === 'folder'
    const to = isFolder
      ? (parentPath(from) ? `${parentPath(from)}/${name}` : name)
      : notePath(parentPath(from), name)
    if (to === from) return
    // A note that has never been synced does not exist on the server; renaming
    // it is purely local and must not call PATCH /api/move.
    const localNote = isFolder ? undefined : notesRef.current.find((n) => n.path === from)
    const unsyncedNote = !!localNote && localNote.version === ''
    if (!navigator.onLine && !unsyncedNote) { notify('离线时无法重命名，请联网后重试'); return }

    try {
      if (!unsyncedNote) await api.move(from, to)
      if (isFolder) {
        const affected = notesRef.current.filter((n) => n.path.startsWith(`${from}/`))
        const moved = affected.map((n) => ({ ...n, path: shiftPath(n.path, from, to), updatedAt: Date.now() }))
        const map = new Map(notesRef.current.map((n) => {
          const next = moved.find((m) => m.path === shiftPath(n.path, from, to))
          return [next?.path || n.path, next || n]
        }))
        notesRef.current = [...map.values()]
        setNotes(notesRef.current)
        for (const n of moved) { await putNote(n); await dropNote(n.path) }
        replaceEntries((prev) => prev.map((e) => ({ ...e, path: shiftPath(e.path, from, to) })))
        setFolder((prev) => shiftPath(prev, from, to))
        setSelectedPath((prev) => prev && prev.startsWith(from) ? shiftPath(prev, from, to) : prev)
      } else {
        const note = notesRef.current.find((n) => n.path === from)
        if (note) {
          const next = { ...note, path: to, updatedAt: Date.now() }
          // replaceNote() matches by note.path, which is already the new path
          // here, so it would leave the old record behind. Replace explicitly.
          notesRef.current = [...notesRef.current.filter((n) => n.path !== from), next]
          setNotes(notesRef.current)
          await putNote(next)
          await dropNote(from)
        }
        replaceEntries((prev) => prev.map((e) => e.path === from ? { ...e, path: to } : e))
        if (selectedRef.current === from) {
          selectedRef.current = to
          setSelectedPath(to)
          setPane('editor')
        }
      }
      setOrigins((prev) => {
        const next = { ...prev }
        Object.keys(next).forEach((k) => { if (next[k] === from) next[k] = to })
        return next
      })
      void setMeta('entries', entriesRef.current)
      notify('已重命名')
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名失败')
    }
  }

  async function deleteNote(path: string) {
    const record = notesRef.current.find((n) => n.path === path)
    const originalName = path.split('/').pop() || 'untitled.md'
    const stamp = Date.now()

    // If a save is in flight, let it settle first. Deleting now would drop the
    // local record while the request is still running, and the save would then
    // recreate the note on the server after the UI said it was deleted.
    if (syncingRef.current.has(path)) {
      for (let i = 0; i < 60 && syncingRef.current.has(path); i++) {
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    const latest = notesRef.current.find((n) => n.path === path) ?? record

    // An unsynced note has no server-side file: remove it locally, no trash.
    if (latest?.version === '') {
      notesRef.current = notesRef.current.filter((n) => n.path !== path)
      setNotes(notesRef.current)
      await dropNote(path)
      replaceEntries((prev) => prev.filter((e) => e.path !== path))
      void setMeta('entries', entriesRef.current)
      setSelectedPath(null)
      setPane('list')
      if (latest) {
        const gone = latest
        notify('已从未同步的笔记中移除', {
          label: '撤销',
          run: () => {
            if (notesRef.current.some((n) => n.path === gone.path)) return
            notesRef.current = [...notesRef.current, gone]
            setNotes(notesRef.current)
            void putNote(gone)
            replaceEntries((prev) => prev.some((e) => e.path === gone.path) ? prev : [...prev, {
              path: gone.path, kind: 'note', version: gone.version, mtime: gone.mtime, size: gone.content.length,
            }])
            void setMeta('entries', entriesRef.current)
          },
        })
      }
      return
    }

    // The server names trash files `.trash/<decimal timestamp>-<name>`. Try to
    // read the real path from the tree first; some backends hide `.trash`, so
    // fall back to the documented naming rule.
    let trashPath = `.trash/${stamp}-${originalName}`
    let guessed = false
    try {
      if (navigator.onLine && !path.startsWith('.')) {
        await api.remove(path, false)
        if (tokenRef.current) {
          try {
            const tree = await api.getTree()
            entriesRef.current = tree.entries
            setEntries(tree.entries)
            void setMeta('entries', tree.entries)
            const found = tree.entries
              .filter((e) => e.kind === 'note'
                && e.path.startsWith('.trash/')
                && (e.path.split('/').pop() || '').endsWith(originalName)
                && e.mtime >= stamp - 2000)
              .sort((a, b) => b.mtime - a.mtime)[0]
            if (found) trashPath = found.path
            else guessed = true
          } catch {
            guessed = true
          }
        } else {
          guessed = true
        }
      }

      const updatedOrigins = { ...originsRef.current, [trashPath]: path }
      if (latest) {
        const inTrash: NoteRecord = { ...latest, path: trashPath, dirty: 0, pending: 0, updatedAt: Date.now() }
        notesRef.current = [...notesRef.current.filter((n) => n.path !== path), inTrash]
        setNotes(notesRef.current)
        await dropNote(path)
        await putNote(inTrash)
      }
      replaceEntries((prev) => [
        ...prev.filter((e) => e.path !== path),
        { path: trashPath, kind: 'note', version: latest?.version || '', mtime: Date.now(), size: latest?.content.length || 0 },
      ])
      setOrigins(updatedOrigins)
      void setMeta('trashOrigins', updatedOrigins)
      void setMeta('entries', entriesRef.current)
      setSelectedPath(null)
      setPane('list')
      notify(guessed ? '已移到回收站（路径按服务端规则推断）' : '已移到回收站', {
        label: '撤销',
        run: () => { void restoreNote(trashPath, path) },
      })
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败')
    }
  }

  async function deleteFolder(path: string) {
    if (!path) return
    const affected = (p: string) => p === path || p.startsWith(`${path}/`)
    const name = path.split('/').pop() || path
    const notePaths = new Set([
      ...entriesRef.current.filter((e) => e.kind === 'note' && affected(e.path)).map((e) => e.path),
      ...notesRef.current.filter((n) => affected(n.path)).map((n) => n.path),
    ])
    const count = notePaths.size
    const message = count > 0
      ? `把「${name}」及其中 ${count} 篇笔记移到回收站？`
      : `把「${name}」移到回收站？`
    if (!window.confirm(message)) return
    if (!navigator.onLine) { notify('当前离线，无法删除文件夹，请联网后重试'); return }
    const stampApprox = Date.now()
    const originalPaths = [...notePaths]

    try {
      await api.remove(path, false)
      const removed = notesRef.current.filter((n) => affected(n.path))
      notesRef.current = notesRef.current.filter((n) => !affected(n.path))
      setNotes(notesRef.current)
      for (const n of removed) await dropNote(n.path)
      replaceEntries((prev) => prev.filter((e) => !affected(e.path)))
      void setMeta('entries', entriesRef.current)
      setFolder((prev) => (affected(prev) ? parentPath(path) : prev))
      if (selectedRef.current && affected(selectedRef.current)) {
        selectedRef.current = null
        setSelectedPath(null)
        setPane('list')
      }
      await refreshTree()
      // Record where each trashed note came from so restoring it later
      // returns it to its original folder instead of the root.
      const trashEntries = entriesRef.current.filter(
        (e) => e.kind === 'note' && e.path.startsWith('.trash/'),
      )
      const discovered: Record<string, string> = {}
      const consumed = new Set<string>()
      for (const orig of originalPaths) {
        const rel = orig.startsWith(`${path}/`) ? orig.slice(path.length + 1) : orig.split('/').pop() || ''
        const candidates = trashEntries
          .filter((e) => !consumed.has(e.path) && e.path.endsWith(`-${name}/${rel}`))
          .sort((a, b) => Math.abs(a.mtime - stampApprox) - Math.abs(b.mtime - stampApprox))
        if (candidates[0]) {
          discovered[candidates[0].path] = orig
          consumed.add(candidates[0].path)
        }
      }
      if (Object.keys(discovered).length) {
        const nextOrigins = { ...originsRef.current, ...discovered }
        setOrigins(nextOrigins)
        void setMeta('trashOrigins', nextOrigins)
      }
      notify('文件夹已移到回收站')
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除文件夹失败')
    }
  }

  async function restoreNote(path: string, explicitTarget?: string) {
    const target = explicitTarget || originsRef.current[path] || notePath('', titleFromPath(path).replace(/^\d+-(?:\d+-)?/, ''))
    let source = path

    const applyLocal = async () => {
      // The server may use a different trash path than our local guess.
      const localPaths = [...new Set([source, path])]
      const record = notesRef.current.find((n) => localPaths.includes(n.path))
      if (record) {
        const restored: NoteRecord = { ...record, path: target, updatedAt: Date.now() }
        notesRef.current = [...notesRef.current.filter((n) => !localPaths.includes(n.path)), restored]
        setNotes(notesRef.current)
        for (const old of localPaths) await dropNote(old)
        await putNote(restored)
      }
      replaceEntries((prev) => prev.map((e) => localPaths.includes(e.path) ? { ...e, path: target } : e))
      const nextOrigins = { ...originsRef.current }
      localPaths.forEach((old) => { delete nextOrigins[old] })
      setOrigins(nextOrigins)
      void setMeta('trashOrigins', nextOrigins)
      void setMeta('entries', entriesRef.current)
      setSelectedPath(target)
      setPane('editor')
      notify('已恢复')
    }

    try {
      if (navigator.onLine) {
        try {
          await api.move(source, target)
        } catch (err) {
          // 400 usually means the guessed trash path does not exist. Refresh
          // the tree and retry once with the real server-side path.
          if (!(err instanceof ApiError && err.status === 400)) throw err
          await refreshTree()
          const originalName = path.split('/').pop() || ''
          const candidates = [
            ...entriesRef.current,
            ...notesRef.current.map((n) => ({
              path: n.path, kind: 'note' as const, version: n.version, mtime: n.mtime, size: n.content.length,
            })),
          ].filter((e) => e.kind === 'note'
            && e.path.startsWith('.trash/')
            && (e.path.split('/').pop() || '').endsWith(originalName))
            .sort((a, b) => b.mtime - a.mtime)
          const real = candidates.find((e) => e.path !== source)
          if (!real) {
            notify('云端没有对应的回收站文件，已仅在本地恢复')
            await applyLocal()
            return
          }
          source = real.path
          await api.move(source, target)
        }
      }
      await applyLocal()
    } catch (err) {
      notify(err instanceof Error ? err.message : '恢复失败')
    }
  }

  async function purgeNote(path: string) {
    if (!window.confirm('彻底删除这篇笔记？此操作无法撤销。')) return
    try {
      if (navigator.onLine) {
        try {
          await api.remove(path, true)
        } catch (err) {
          // The guessed trash path may not exist on the server; treat 400 as
          // "already gone" so the local copy can still be purged.
          if (!(err instanceof ApiError && err.status === 400)) throw err
        }
      }
      notesRef.current = notesRef.current.filter((n) => n.path !== path)
      setNotes(notesRef.current)
      await dropNote(path)
      replaceEntries((prev) => prev.filter((e) => e.path !== path))
      const nextOrigins = { ...originsRef.current }
      delete nextOrigins[path]
      setOrigins(nextOrigins)
      void setMeta('trashOrigins', nextOrigins)
      void setMeta('entries', entriesRef.current)
      notify('已彻底删除')
    } catch (err) {
      notify(err instanceof Error ? err.message : '删除失败')
    }
  }

  /* ---------- export ---------- */

  function exportNote(path: string) {
    const note = notesRef.current.find((n) => n.path === path)
    if (!note) return
    downloadText(`${titleFromPath(path)}.md`, note.content)
    notify('已导出 Markdown')
  }

  async function exportAll() {
    // Make sure the local cache matches the server before zipping, so the
    // export is a complete backup rather than "whatever this device has".
    if (navigator.onLine && tokenRef.current) await refreshTree()
    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    const exportNotes = notesRef.current.filter((n) => !n.path.startsWith('.trash/'))
    const assetPaths = new Set<string>()
    for (const note of exportNotes) {
      zip.file(note.path, note.content)
      for (const match of note.content.matchAll(/\((\.assets\/[^)\s]+)\)/g)) assetPaths.add(match[1])
    }
    let failedAssets = 0
    await Promise.all([...assetPaths].map(async (assetPath) => {
      try {
        zip.file(assetPath, await api.getAssetBlob(assetPath))
      } catch {
        failedAssets++
      }
    }))
    const blob = await zip.generateAsync({ type: 'blob' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `quiet-notes-${new Date().toISOString().slice(0, 10)}.zip`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify(failedAssets ? `已导出全部笔记（${failedAssets} 个附件下载失败）` : '已导出全部笔记')
  }

  /* ---------- global events ---------- */

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const meta = e.metaKey || e.ctrlKey
      if (meta && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'j')) {
        e.preventDefault()
        setSearchOpen(true)
      } else if (meta && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (isComposing(e)) return
        const path = selectedRef.current
        if (path) void saveNote(path)
      } else if (e.key === 'Escape') {
        setSearchOpen(false)
        setCreateKind(null)
        setRenameTarget(null)
        setSidebarOpen(false)
      }
    }
    function onBeforeUnload(e: BeforeUnloadEvent) {
      const dirty = notesRef.current.some((n) => n.dirty || n.pending)
      if (!dirty) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------- navigation helpers ---------- */

  function toggleFocus() {
    setModes((prev) => ({ ...prev, focus: !prev.focus }))
  }

  function selectFolder(path: string) {
    setFolder(path)
    setSelectedPath(null)
    setTrashOpen(false)
    setPane('list')
    setSidebarOpen(false)
  }

  function selectNote(path: string) {
    setSelectedPath(path)
    setFolder(parentPath(path))
    setTrashOpen(false)
    setPane('editor')
    setSidebarOpen(false)
  }

  const activeNote = selectedPath ? notes.find((n) => n.path === selectedPath) || null : null
  let status: SyncState = 'synced'
  if (activeNote) {
    if (conflict?.mine.path === selectedPath || dismissedConflict?.mine.path === selectedPath) status = 'conflict'
    else if (syncingSet.has(activeNote.path)) status = 'syncing'
    else if (activeNote.pending) status = 'pending'
    else if (activeNote.dirty) status = 'dirty'
  }

  if (!token) {
    return <Login onLogin={(value) => { setToken(value); setTokenState(value); notify('欢迎回来') }} />
  }

  return (
    <div
      className={`app-shell ${sidebarOpen ? 'sidebar-open' : ''} ${modes.focus ? 'focus-shell' : ''} ${trashOpen ? 'trash-shell' : ''}`}
      data-pane={pane}
      data-theme={theme}
      data-mode={mode}
    >
      {sidebarOpen && <div className="drawer-backdrop" onClick={() => setSidebarOpen(false)} />}

      <Sidebar
        entries={entries}
        folder={folder}
        selectedPath={selectedPath}
        trashOpen={trashOpen}
        theme={theme}
        mode={mode}
        dirtyCount={notes.filter((n) => n.dirty).length}
        pendingCount={notes.filter((n) => n.pending).length}
        onSelectFolder={selectFolder}
        onSelectNote={selectNote}
        onDeleteNote={(p) => void deleteNote(p)}
        onDeleteFolder={(p) => void deleteFolder(p)}
        onCreate={openCreate}
        onSearch={() => setSearchOpen(true)}
        onTrash={() => { setTrashOpen(true); setSelectedPath(null); setPane('list'); setSidebarOpen(false) }}
        onExportAll={() => void exportAll()}
        onTheme={(t) => { setTheme(t); if (t === 'night') setMode('dark') }}
        onMode={setMode}
        onClose={() => setSidebarOpen(false)}
        onToggleFocus={toggleFocus}
        editorFontSize={editorFontSize}
        onEditorFontSize={(size) => setEditorFontSize(clampEditorFontSize(size))}
      />

      <button className="mobile-menu-btn" onClick={() => setSidebarOpen(true)} aria-label="打开侧栏"><Menu size={20} /></button>

      {trashOpen ? (
        <TrashView
          entries={entries}
          origins={origins}
          onRestore={(p) => void restoreNote(p)}
          onPurge={(p) => void purgeNote(p)}
          onBack={() => { setTrashOpen(false); setPane('list') }}
          onExpand={modes.focus ? toggleFocus : undefined}
        />
      ) : (
        <>
          {!modes.focus && (
            <NoteList
              entries={entries}
              notes={notes}
              folder={folder}
              selectedPath={selectedPath}
              sort={sort}
              loading={!loaded}
              onSort={setSort}
              onOpenNote={selectNote}
              onOpenFolder={selectFolder}
              onCreateNote={() => openCreate('note')}
              onCreateFolder={() => openCreate('folder')}
              onBack={() => selectFolder(parentPath(folder))}
            />
          )}
          {!trashOpen && (activeNote ? (
            <Suspense fallback={<EditorSkeleton />}>
              <EditorPane
                note={activeNote}
                bump={selectedPath ? bumps[selectedPath] || 0 : 0}
                status={status}
                remoteChanged={!!selectedPath && remoteSet.has(selectedPath)}
                syncing={!!selectedPath && syncingSet.has(selectedPath)}
                modes={modes}
                token={token}
                onChange={handleChange}
                onSave={(p) => void saveNote(p)}
                onRename={(p) => { setFieldValue(titleFromPath(p)); setRenameTarget(p) }}
                onDelete={(p) => void deleteNote(p)}
                onExport={exportNote}
                onPrint={() => window.print()}
                onSearch={() => setSearchOpen(true)}
                onNewNote={() => openCreate('note')}
                onOpenFolder={selectFolder}
                onToggleMode={(key) => setModes((prev) => ({ ...prev, [key]: !prev[key] }))}
                onBack={() => setPane('list')}
              />
            </Suspense>
          ) : (
            <EmptyEditor onExpand={modes.focus ? toggleFocus : undefined} />
          ))}
        </>
      )}

      {searchOpen && (
        <Suspense fallback={null}>
        <SearchDialog
          notes={notes}
          onClose={() => setSearchOpen(false)}
          onOpen={(p) => { selectNote(p); setSearchOpen(false) }}
        />
        </Suspense>
      )}

      {conflict && (
        <ConflictDialog
          mine={conflict.mine}
          theirs={conflict.theirs}
          onResolve={(choice, merged) => void resolveConflict(choice, merged)}
          onClose={() => { setDismissedConflict(conflict); setConflict(null); notify('冲突已暂存，保存前需要先处理') }}
        />
      )}

      {createKind && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setCreateKind(null) }}>
          <div className="small-dialog" role="dialog" aria-label={createKind === 'note' ? '新建笔记' : '新建文件夹'}>
            <h2>{createKind === 'note' ? '新建笔记' : '新建文件夹'}</h2>
            <p>名称会成为文件名{createKind === 'note' ? '（自动补上 .md）' : ''}。</p>
            <p className="create-location">位置：{folder || '全部笔记（根目录）'}</p>
            <input
              autoFocus
              value={fieldValue}
              placeholder={createKind === 'note' ? '例如：读书札记' : '例如：项目 A'}
              onChange={(e) => setFieldValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void createItem() }}
            />
            <div className="dialog-actions">
              <button className="btn ghost" onClick={() => setCreateKind(null)}>取消</button>
              <button className="btn primary" onClick={() => void createItem()}>
                {createKind === 'note' ? <Plus size={16} /> : <FolderPlus size={16} />} 创建
              </button>
            </div>
          </div>
        </div>
      )}

      {renameTarget && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setRenameTarget(null) }}>
          <div className="small-dialog" role="dialog" aria-label="重命名">
            <h2>重命名</h2>
            <p>新名称：{renameTarget.split('/').pop()}</p>
            <input
              autoFocus
              value={fieldValue}
              onChange={(e) => setFieldValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void renameItem() }}
            />
            <div className="dialog-actions">
              <button className="btn ghost" onClick={() => setRenameTarget(null)}><X size={15} /> 取消</button>
              <button className="btn primary" onClick={() => void renameItem()}>重命名</button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              className="toast-action"
              onClick={() => {
                dismissToast()
                toast.onAction?.()
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
