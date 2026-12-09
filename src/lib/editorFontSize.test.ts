import { describe, expect, it } from 'vitest'
import { clampEditorFontSize, EDITOR_FONT_DEFAULT } from './editorFontSize'

describe('editor font size clamp', () => {
  it('keeps in-range values and rounds', () => {
    expect(clampEditorFontSize(13)).toBe(13)
    expect(clampEditorFontSize('17')).toBe(17)
    expect(clampEditorFontSize(15.6)).toBe(16)
  })

  it('clamps to the 12–20 range', () => {
    expect(clampEditorFontSize(4)).toBe(12)
    expect(clampEditorFontSize(99)).toBe(20)
  })

  it('falls back to the default for invalid stored values', () => {
    expect(clampEditorFontSize(null)).toBe(EDITOR_FONT_DEFAULT)
    expect(clampEditorFontSize('abc')).toBe(EDITOR_FONT_DEFAULT)
    expect(clampEditorFontSize(undefined)).toBe(EDITOR_FONT_DEFAULT)
  })
})
