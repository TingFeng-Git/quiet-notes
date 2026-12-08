import { describe, expect, it } from 'vitest'
import { collectAssetRefs, isAssetPath, normalizeAssetRef } from '../shared/assets'

describe('isAssetPath', () => {
  it('只接受 .assets 下的单段文件名', () => {
    expect(isAssetPath('.assets/a.png')).toBe(true)
    expect(isAssetPath('.assets/2026-12-03-abc.png')).toBe(true)
    expect(isAssetPath('.assets/图 1.png')).toBe(true)
  })

  it('拒绝空名、多级路径、穿越和反斜杠', () => {
    expect(isAssetPath('.assets/')).toBe(false)
    expect(isAssetPath('.assets/a/b.png')).toBe(false)
    expect(isAssetPath('.assets/../a.png')).toBe(false)
    expect(isAssetPath('.assets/a\\b.png')).toBe(false)
    expect(isAssetPath('.assets/a\u0000.png')).toBe(false)
    expect(isAssetPath('a.png')).toBe(false)
  })
})

describe('normalizeAssetRef', () => {
  it('把三种前导写法归一为规范形式', () => {
    expect(normalizeAssetRef('.assets/a.png')).toBe('.assets/a.png')
    expect(normalizeAssetRef('./.assets/a.png')).toBe('.assets/a.png')
    expect(normalizeAssetRef('/.assets/a.png')).toBe('.assets/a.png')
  })

  it('解码百分号编码', () => {
    expect(normalizeAssetRef('.assets%2Fa.png')).toBe('.assets/a.png')
    expect(normalizeAssetRef('.assets/%E5%9B%BE.png')).toBe('.assets/图.png')
  })

  it('非法或非附件引用返回 null', () => {
    expect(normalizeAssetRef('.assets/a/b.png')).toBeNull()
    expect(normalizeAssetRef('.assets/../a.png')).toBeNull()
    expect(normalizeAssetRef('assets/a.png')).toBeNull()
    expect(normalizeAssetRef('https://example.com/a.png')).toBeNull()
    expect(normalizeAssetRef('.assets/%zz.png')).toBeNull()
  })
})

describe('collectAssetRefs', () => {
  it('收集原始、前导斜杠与 ./ 写法，并去重', () => {
    const refs = collectAssetRefs('见 .assets/a.png 与 /.assets/b.png，又是 ./.assets/a.png')
    expect(refs).toEqual(new Set(['.assets/a.png', '.assets/b.png']))
  })

  it('解析带标题的 Markdown 图片', () => {
    expect(collectAssetRefs('![图](.assets/a.png "标题")')).toEqual(new Set(['.assets/a.png']))
    expect(collectAssetRefs('![](/.assets/b.png)')).toEqual(new Set(['.assets/b.png']))
  })

  it('代码块里的引用也计入', () => {
    const refs = collectAssetRefs('```\n![x](.assets/in-code.png)\n```')
    expect(refs).toEqual(new Set(['.assets/in-code.png']))
  })

  it('解析 /api/asset 查询参数（相对与绝对 URL）', () => {
    const refs = collectAssetRefs(
      '![](/api/asset?path=.assets%2Fa.png&token=abc) ' +
        '![](https://notes.example.com/api/asset?path=.assets%2Fb.png&token=def)',
    )
    expect(refs).toEqual(new Set(['.assets/a.png', '.assets/b.png']))
  })

  it('去掉句末标点，但不误伤扩展名', () => {
    expect(collectAssetRefs('参考 .assets/a.png.')).toEqual(new Set(['.assets/a.png']))
    expect(collectAssetRefs('列表：.assets/a.png, .assets/b.png；')).toEqual(
      new Set(['.assets/a.png', '.assets/b.png']),
    )
  })

  it('忽略穿越、多级路径与空引用', () => {
    expect(collectAssetRefs('.assets/../a.png').size).toBe(0)
    expect(collectAssetRefs('.assets/a/b.png').size).toBe(0)
    expect(collectAssetRefs('.assets/').size).toBe(0)
  })

  it('不把普通 URL 当成附件', () => {
    expect(collectAssetRefs('https://example.com/image.png').size).toBe(0)
    expect(collectAssetRefs('/api/other?path=.assets%2Fa.png').size).toBe(0)
    expect(collectAssetRefs('/api/asset?token=abc').size).toBe(0)
  })
})
