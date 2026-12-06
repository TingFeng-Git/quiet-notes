/**
 * Tokenizer for MiniSearch that understands CJK text.
 *
 * MiniSearch's default tokenizer splits on spaces/punctuation, so a Chinese
 * sentence becomes one giant token and mid-sentence queries never match.
 * For Han/Hiragana/Katakana/Hangul runs we emit single characters plus
 * adjacent bigrams (so "喜欢" matches inside "我喜欢写笔记"), while Latin
 * words keep whole-word tokens.
 */
function isCjk(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0x3400 && cp <= 0x4dbf) || // Extension A
    (cp >= 0xf900 && cp <= 0xfaff) || // Compatibility Ideographs
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
    (cp >= 0xac00 && cp <= 0xd7af) // Hangul syllables
  )
}

export function tokenizeCjk(text: string): string[] {
  const tokens: string[] = []
  let word = ''
  let cjkRun = ''

  const flushWord = () => {
    if (word) tokens.push(word)
    word = ''
  }
  const flushCjk = () => {
    if (!cjkRun) return
    const chars = [...cjkRun]
    for (const ch of chars) tokens.push(ch)
    for (let i = 0; i + 1 < chars.length; i++) tokens.push(chars[i] + chars[i + 1])
    cjkRun = ''
  }

  for (const raw of text.toLowerCase()) {
    if (isCjk(raw)) {
      flushWord()
      cjkRun += raw
    } else if (/[\p{L}\p{N}]/u.test(raw)) {
      flushCjk()
      word += raw
    } else {
      flushWord()
      flushCjk()
    }
  }
  flushWord()
  flushCjk()
  return tokens
}
