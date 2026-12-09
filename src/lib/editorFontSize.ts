export const EDITOR_FONT_KEY = 'quiet-notes.editor-font-size'
export const EDITOR_FONT_MIN = 12
export const EDITOR_FONT_MAX = 20
export const EDITOR_FONT_DEFAULT = 15

/** Clamp a stored/requested editor font size to the supported range. */
export function clampEditorFontSize(value: unknown): number {
  if (value == null || value === '') return EDITOR_FONT_DEFAULT
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return EDITOR_FONT_DEFAULT
  return Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(n)))
}
