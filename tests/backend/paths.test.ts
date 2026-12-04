import { describe, expect, it } from 'vitest'
import { normalizePath } from '../../shared/paths'

describe('normalizePath — 百分号编码', () => {
  it('解码一次后拒绝 .. 穿越', () => {
    expect(() => normalizePath('%2e%2e%2f')).toThrow(/不能包含/)
    expect(() => normalizePath('..%2F..%2Fetc%2Fpasswd')).toThrow(/不能包含/)
    expect(() => normalizePath('%2e%2e%2fsecret.md')).toThrow()
  })

  it('双编码只解码一层，得到字面文件名而不是穿越', () => {
    expect(normalizePath('%252e%252e%252f')).toBe('%2e%2e%2f')
  })

  it('中文文件名保持原样（可直接传入或 percent 编码）', () => {
    expect(normalizePath('工作/周报.md')).toBe('工作/周报.md')
    expect(normalizePath('%E5%B7%A5%E4%BD%9C/%E5%91%A8%E6%8A%A5.md')).toBe('工作/周报.md')
  })

  it('含 % 的普通文件名幂等', () => {
    expect(normalizePath('100%.md')).toBe('100%.md')
    expect(normalizePath('折扣%20说明.md')).toBe('折扣 说明.md')
    expect(normalizePath('100%.md')).toBe(normalizePath('100%.md'))
  })

  it('解码后或原始的反斜杠都被拒绝', () => {
    expect(() => normalizePath('a%5Cb.md')).toThrow(/反斜杠/)
    expect(() => normalizePath('a\\b.md')).toThrow(/反斜杠/)
  })

  it('无有效转义的字面 % 保留；混合合法与非法转义则报错', () => {
    expect(normalizePath('%zz.md')).toBe('%zz.md')
    expect(() => normalizePath('%2e%zz.md')).toThrow(/百分号/)
  })
})
