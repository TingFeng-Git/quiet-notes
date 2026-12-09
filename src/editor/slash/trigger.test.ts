import { describe, expect, it } from 'vitest'
import { findSlashTrigger } from './trigger'

describe('slash trigger', () => {
  it('triggers at the start of the block', () => {
    expect(findSlashTrigger('/')).toEqual({ slashIndex: 0, query: '' })
    expect(findSlashTrigger('/h2')).toEqual({ slashIndex: 0, query: 'h2' })
  })

  it('triggers after a space in the middle of a line', () => {
    expect(findSlashTrigger('hello /h2')).toEqual({ slashIndex: 6, query: 'h2' })
    expect(findSlashTrigger('你好世界 /标题')).toEqual({ slashIndex: 5, query: '标题' })
  })

  it('triggers after a full-width space', () => {
    expect(findSlashTrigger('你好　/h2')?.query).toBe('h2')
  })

  it('does not trigger tight against letters or CJK text', () => {
    expect(findSlashTrigger('hello/h2')).toBeNull()
    expect(findSlashTrigger('你好世界/h2')).toBeNull()
    expect(findSlashTrigger('and/or')).toBeNull()
  })

  it('does not trigger inside URLs or dates', () => {
    expect(findSlashTrigger('https://example.com')).toBeNull()
    expect(findSlashTrigger('2026/12/09')).toBeNull()
  })

  it('stops when the query contains a space or punctuation', () => {
    expect(findSlashTrigger('/h2 ')).toBeNull()
    expect(findSlashTrigger('hello /h2.')).toBeNull()
  })

  it('only the last slash counts', () => {
    expect(findSlashTrigger('a /b/c')).toBeNull()
    expect(findSlashTrigger('/a /h1')).toEqual({ slashIndex: 3, query: 'h1' })
  })

  it('accepts digits and CJK in the query', () => {
    expect(findSlashTrigger('/标题1')?.query).toBe('标题1')
  })
})
