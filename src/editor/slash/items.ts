export type SlashGroup = 'basic' | 'common'

export interface SlashItem {
  id: string
  label: string
  keywords: string[]
  icon: string
  group: SlashGroup
}

function icon(body: string): string {
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}

const ICONS = {
  text: icon('<path d="M5 6h14M12 6v12M9 18h6"/>'),
  heading: (level: number) => icon(`<path d="M3 5v14M11 5v14M3 12h8"/><text x="12" y="19" font-size="10" font-weight="600" fill="currentColor" stroke="none">${level}</text>`),
  quote: icon('<path d="M7 7h4v6a4 4 0 0 1-4 4M15 7h4v6a4 4 0 0 1-4 4"/>'),
  hr: icon('<path d="M4 12h16"/>'),
  bullet: icon('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="5" cy="6" r="1"/><circle cx="5" cy="12" r="1"/><circle cx="5" cy="18" r="1"/>'),
  ordered: icon('<path d="M10 6h10M10 12h10M10 18h10M4 5h2v4M4 12h2l-2 4h2"/>'),
  task: icon('<rect x="4" y="5" width="15" height="14" rx="2"/><path d="m7 12 2 2 4-4"/>'),
  image: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m4 18 5-5 4 3 3-3 4 4"/>'),
  code: icon('<path d="m9 8-4 4 4 4M15 8l4 4-4 4"/>'),
  table: icon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>'),
  math: icon('<path d="M5 5h14M12 5v14M8 19h8"/>'),
  callout: icon('<path d="M12 3 3 8v8l9 5 9-5V8l-9-5Z"/><path d="M12 8v5M12 16h.01"/>'),
}

export const SLASH_ITEMS: SlashItem[] = [
  { id: 'text', label: '文本', keywords: ['wenben', 'text', 'paragraph', 'zhengwen'], icon: ICONS.text, group: 'basic' },
  { id: 'h1', label: '标题 1', keywords: ['biaoti', 'title', 'h1', 'yijibiaoti'], icon: ICONS.heading(1), group: 'basic' },
  { id: 'h2', label: '标题 2', keywords: ['biaoti', 'title', 'h2'], icon: ICONS.heading(2), group: 'basic' },
  { id: 'h3', label: '标题 3', keywords: ['biaoti', 'title', 'h3'], icon: ICONS.heading(3), group: 'basic' },
  { id: 'h4', label: '标题 4', keywords: ['biaoti', 'title', 'h4'], icon: ICONS.heading(4), group: 'basic' },
  { id: 'h5', label: '标题 5', keywords: ['biaoti', 'title', 'h5'], icon: ICONS.heading(5), group: 'basic' },
  { id: 'quote', label: '引用', keywords: ['yinyong', 'quote', 'blockquote'], icon: ICONS.quote, group: 'basic' },
  { id: 'hr', label: '分隔线', keywords: ['fengexian', 'hr', 'divider', 'line'], icon: ICONS.hr, group: 'basic' },
  { id: 'bullet', label: '无序列表', keywords: ['wuxuliebiao', 'ul', 'bullet', 'list'], icon: ICONS.bullet, group: 'common' },
  { id: 'ordered', label: '有序列表', keywords: ['youxuliebiao', 'ol', 'ordered', 'list'], icon: ICONS.ordered, group: 'common' },
  { id: 'task', label: '任务列表', keywords: ['renwu', 'task', 'todo', 'checkbox'], icon: ICONS.task, group: 'common' },
  { id: 'image', label: '图片', keywords: ['tupian', 'image', 'picture', 'photo'], icon: ICONS.image, group: 'common' },
  { id: 'code', label: '代码块', keywords: ['daima', 'code', 'codeblock'], icon: ICONS.code, group: 'common' },
  { id: 'table', label: '表格', keywords: ['biaoge', 'table'], icon: ICONS.table, group: 'common' },
  { id: 'math', label: '公式', keywords: ['gongshi', 'math', 'latex', 'formula'], icon: ICONS.math, group: 'common' },
  { id: 'callout', label: '高亮块', keywords: ['gao', 'gaoliang', 'hlk', 'callout', 'highlight'], icon: ICONS.callout, group: 'common' },
]

/** label or any pinyin/alias keyword contains the query, case-insensitive. */
export function filterItems(query: string, items: SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return items
  return items.filter((item) => item.label.toLowerCase().includes(needle)
    || item.keywords.some((keyword) => keyword.toLowerCase().includes(needle)))
}
