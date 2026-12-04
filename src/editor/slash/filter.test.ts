import { describe, expect, it } from 'vitest'
import { filterItems, SLASH_ITEMS } from './items'

function ids(query: string): string[] {
  return filterItems(query).map((item) => item.id)
}

describe('slash menu pinyin filter', () => {
  it('finds the callout item by pinyin, abbreviation and English', () => {
    for (const query of ['gao', 'gaoliang', 'hlk', 'callout', 'highlight']) {
      expect(ids(query)).toContain('callout')
    }
  })

  it('finds headings by pinyin', () => {
    expect(ids('biaoti')).toEqual(expect.arrayContaining(['h1', 'h2', 'h3']))
  })

  it('returns every item for an empty query', () => {
    expect(filterItems('')).toHaveLength(SLASH_ITEMS.length)
    expect(filterItems('   ')).toHaveLength(SLASH_ITEMS.length)
  })

  it('is case-insensitive', () => {
    expect(ids('GAOLIANG')).toContain('callout')
    expect(ids('CaLLoUt')).toContain('callout')
    expect(ids('BIAOTI')).toContain('h1')
  })
})
