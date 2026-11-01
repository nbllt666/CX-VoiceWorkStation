import { create } from 'zustand'

export type ToastKind = 'info' | 'success' | 'warning' | 'error'

export interface ToastItem {
  id: string
  kind: ToastKind
  title: string
  message?: string
  durationMs: number
}

interface ToastState {
  toasts: ToastItem[]
  notify: (kind: ToastKind, title: string, message?: string, durationMs?: number) => string
  dismiss: (id: string) => void
  clear: () => void
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()
let sequence = 0

function makeId(): string {
  sequence += 1
  return `toast-${Date.now()}-${sequence}`
}

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  notify: (kind, title, message, durationMs = kind === 'error' ? 6_000 : 4_000) => {
    const id = makeId()
    set((state) => ({ toasts: [...state.toasts, { id, kind, title, message, durationMs }] }))
    if (durationMs > 0) {
      const timer = setTimeout(() => get().dismiss(id), durationMs)
      timers.set(id, timer)
    }
    return id
  },
  dismiss: (id) => {
    const timer = timers.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.delete(id)
    }
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }))
  },
  clear: () => {
    timers.forEach((timer) => clearTimeout(timer))
    timers.clear()
    set({ toasts: [] })
  },
}))
