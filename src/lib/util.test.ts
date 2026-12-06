import { describe, expect, it } from 'vitest'
import { extractAssets } from './util'

describe('extractAssets', () => {
  it('returns data URLs parallel to placeholders for save-result mapping', () => {
    const dataUrl = 'data:image/png;base64,aGk='
    const { content, assets, placeholders, dataUrls } = extractAssets(`x ![a](${dataUrl}) y`)
    expect(content).toContain(placeholders[0])
    expect(dataUrls).toEqual([dataUrl])
    expect(assets).toHaveLength(1)
    expect(assets[0].name).toMatch(/\.png$/)
    expect(assets[0].mime).toBe('image/png')
  })
  it('leaves markdown without images untouched', () => {
    const { content, assets, dataUrls } = extractAssets('# 纯文本')
    expect(content).toBe('# 纯文本')
    expect(assets).toEqual([])
    expect(dataUrls).toEqual([])
  })
})
