import { useState } from 'react'
import { AlertTriangle, Columns2, Cloud, Save, X } from 'lucide-react'
import type { NoteRecord } from '../lib/db'
import type { NotePayload } from '@shared/types'

type Choice = 'mine' | 'cloud' | 'merge'

interface Props {
  mine: NoteRecord
  theirs: NotePayload
  onResolve(choice: Choice, merged?: string): void
  onClose(): void
}

export function ConflictDialog({ mine, theirs, onResolve, onClose }: Props) {
  const [choice, setChoice] = useState<Choice>('merge')
  const [merged, setMerged] = useState(mine.content)

  return (
    <div className="overlay">
      <div className="conflict-dialog" role="alertdialog" aria-label="同步冲突">
        <header>
          <span className="conflict-icon"><AlertTriangle size={19} /></span>
          <div>
            <h2>这篇笔记出现了分歧</h2>
            <p>云端和本地都有改动。服务端版本已另存为一份本地副本，不会丢失。</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </header>

        <div className="conflict-tabs">
          <button className={choice === 'mine' ? 'active' : ''} onClick={() => setChoice('mine')}><Save size={15} /> 保留我的</button>
          <button className={choice === 'cloud' ? 'active' : ''} onClick={() => setChoice('cloud')}><Cloud size={15} /> 使用云端</button>
          <button className={choice === 'merge' ? 'active' : ''} onClick={() => setChoice('merge')}><Columns2 size={15} /> 并排合并</button>
        </div>

        {choice === 'merge' ? (
          <div className="merge-grid">
            <label>
              <span>我的版本</span>
              <textarea readOnly value={mine.content} />
            </label>
            <label>
              <span>云端版本</span>
              <textarea readOnly value={theirs.content} />
            </label>
            <label className="merge-result">
              <span>合并结果（可编辑）</span>
              <textarea value={merged} onChange={(e) => setMerged(e.target.value)} />
            </label>
          </div>
        ) : (
          <div className="conflict-preview">
            <pre>{choice === 'mine' ? mine.content : theirs.content}</pre>
          </div>
        )}

        <footer>
          <button className="btn ghost" onClick={onClose}>稍后处理</button>
          <button
            className="btn primary"
            onClick={() => onResolve(choice, choice === 'merge' ? merged : undefined)}
          >
            {choice === 'mine' ? '用我的版本覆盖云端' : choice === 'cloud' ? '使用云端版本' : '保存合并结果'}
          </button>
        </footer>
      </div>
    </div>
  )
}
