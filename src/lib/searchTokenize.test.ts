import { describe, expect, it } from 'vitest'
import { tokenizeCjk } from './searchTokenize'

describe('tokenizeCjk', () => {
  it('emits bigrams so mid-sentence Chinese queries match', () => {
    const tokens = tokenizeCjk('我喜欢写笔记')
    expect(tokens).toContain('喜欢')
    expect(tokens).toContain('写笔')
    expect(tokens).toContain('喜')
  })
  it('keeps latin words whole and lowercases', () => {
    expect(tokenizeCjk('Hello Markdown World')).toEqual(['hello', 'markdown', 'world'])
  })
  it('mixes CJK and latin', () => {
    const tokens = tokenizeCjk('用React写笔记 v2')
    expect(tokens).toContain('react')
    expect(tokens).toContain('写笔')
    expect(tokens).toContain('v2')
  })
  it('splits on punctuation', () => {
    expect(tokenizeCjk('读书，笔记。')).toContain('读书')
  })
})

describe('tokenizeCjk unicode words', () => {
  it('keeps non-Latin/Latin-script words searchable', () => {
    expect(tokenizeCjk('Αλφα βήτα')).toContain('αλφα')
    expect(tokenizeCjk('café résumé')).toContain('café')
  })
})
