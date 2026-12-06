import { useRef, useState } from 'react'

export interface ToastAction {
  label: string
  run: () => void
}

export interface ToastState {
  message: string
  actionLabel?: string
  onAction?: () => void
}

/** Single transient toast, optionally with an action button (e.g. Undo). */
export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null)
  const timerRef = useRef<number | null>(null)

  function dismiss() {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = null
    setToast(null)
  }

  function notify(message: string, action?: ToastAction) {
    setToast({ message, actionLabel: action?.label, onAction: action?.run })
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setToast(null), action ? 6000 : 3200)
  }

  return { toast, notify, dismissToast: dismiss }
}
