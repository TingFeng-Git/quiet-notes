import { useEffect, useState } from 'react'
import type { ThemeMode, ThemeName } from '../types'

function readLocal<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback
  } catch {
    return fallback
  }
}

/**
 * Theme name + light/dark mode, persisted to localStorage and mirrored to
 * `data-theme`/`data-mode` on <html> (the inline theme-init.js script applies
 * the same values before first paint, so this only keeps them in sync after).
 */
export function useTheme() {
  const [theme, setTheme] = useState<ThemeName>(() => readLocal<ThemeName>('quiet-notes.theme', 'paper'))
  const [mode, setMode] = useState<ThemeMode>(() => readLocal<ThemeMode>('quiet-notes.mode', 'light'))

  useEffect(() => {
    const el = document.documentElement
    el.dataset.theme = theme
    el.dataset.mode = mode
    try {
      localStorage.setItem('quiet-notes.theme', theme)
      localStorage.setItem('quiet-notes.mode', mode)
    } catch { /* storage disabled */ }
    const meta = document.querySelector('meta[name="theme-color"]')
    meta?.setAttribute('content', mode === 'dark' ? '#1c1a18' : '#f7f6f3')
  }, [theme, mode])

  return { theme, setTheme, mode, setMode }
}
