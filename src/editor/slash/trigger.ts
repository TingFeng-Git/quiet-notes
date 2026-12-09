export interface SlashTrigger {
  /** Index of the '/' within the text before the cursor. */
  slashIndex: number
  /** Text between the '/' and the cursor. */
  query: string
}

/** Query characters: letters (incl. CJK), digits, and a few joiners. No spaces. */
const QUERY_RE = /^[\p{L}\p{N}_#-]*$/u

/**
 * A slash only triggers at the start of the text or after whitespace
 * (half- or full-width), so `and/or`, URLs and dates stay ordinary text.
 * Only the last '/' before the cursor is considered.
 */
export function findSlashTrigger(textBeforeCursor: string): SlashTrigger | null {
  const slashIndex = textBeforeCursor.lastIndexOf('/')
  if (slashIndex < 0) return null
  if (slashIndex > 0 && !/\s/.test(textBeforeCursor[slashIndex - 1])) return null
  const query = textBeforeCursor.slice(slashIndex + 1)
  if (!QUERY_RE.test(query)) return null
  return { slashIndex, query }
}
