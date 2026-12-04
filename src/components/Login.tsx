import { useState, type FormEvent } from 'react'
import { ArrowRight, LockKeyhole } from 'lucide-react'
import { api } from '../lib/api'

export function Login({ onLogin }: { onLogin: (token: string) => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!password || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await api.login(password)
      onLogin(res.token)
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="login-glow" aria-hidden="true" />
      <form className="login-card" onSubmit={submit}>
        <div className="login-mark" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <h1>quiet<span>.</span></h1>
        <p className="login-subtitle">一个安静的地方，放你的想法。</p>
        <label className="login-label" htmlFor="password">访问密码</label>
        <div className="login-field">
          <LockKeyhole size={17} strokeWidth={1.7} />
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入密码"
          />
        </div>
        {error && <p className="login-error" role="alert">{error}</p>}
        <button className="login-button" type="submit" disabled={busy || !password}>
          {busy ? '正在进入…' : '进入笔记'}
          <ArrowRight size={17} strokeWidth={1.7} />
        </button>
        <p className="login-footnote">内容保存在本地，只有你主动保存时才同步。</p>
      </form>
    </div>
  )
}
