export type ThemeName = 'paper' | 'calm' | 'sun' | 'night'
export type ThemeMode = 'light' | 'dark'

export interface FocusMode {
  focus: boolean
  typewriter: boolean
  paragraph: boolean
}

export type SyncState = 'synced' | 'dirty' | 'syncing' | 'pending' | 'conflict'
