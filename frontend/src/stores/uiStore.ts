import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { StateStorage } from 'zustand/middleware'
import { broadcastUi, onUiBroadcast } from '@/lib/broadcast'

export type ThemeMode = 'dark' | 'light'
export type Language = 'zh-CN' | 'en-US'

export type ShortcutOverrides = Record<string, string>

interface UiState {
  theme: ThemeMode
  language: Language
  shortcuts: ShortcutOverrides
  /** 每次自增触发 Workspace 重置为默认预设（不持久化） */
  layoutResetToken: number
  setTheme: (theme: ThemeMode) => void
  toggleTheme: () => void
  setLanguage: (language: Language) => void
  setShortcut: (actionId: string, combo: string) => void
  resetShortcuts: () => void
  resetLayout: () => void
}

const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return localStorage.getItem(name)
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, value)
    } catch {
      /* ignore */
    }
  },
  removeItem: (name) => {
    try {
      localStorage.removeItem(name)
    } catch {
      /* ignore */
    }
  },
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: 'dark',
      language: 'zh-CN',
      shortcuts: {},
      layoutResetToken: 0,
      setTheme: (theme) => {
        set({ theme })
        broadcastUi({ type: 'theme', value: theme })
      },
      toggleTheme: () =>
        set((state) => {
          const theme = state.theme === 'dark' ? 'light' : 'dark'
          broadcastUi({ type: 'theme', value: theme })
          return { theme }
        }),
      setLanguage: (language) => {
        set({ language })
        broadcastUi({ type: 'language', value: language })
      },
      setShortcut: (actionId, combo) =>
        set((state) => ({ shortcuts: { ...state.shortcuts, [actionId]: combo } })),
      resetShortcuts: () => set({ shortcuts: {} }),
      resetLayout: () =>
        set((state) => {
          const token = state.layoutResetToken + 1
          broadcastUi({ type: 'layout', value: token })
          return { layoutResetToken: token }
        }),
    }),
    {
      name: 'vws.ui.v1',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: (state) => ({
        theme: state.theme,
        language: state.language,
        shortcuts: state.shortcuts,
      }),
    },
  ),
)

// 接收其他标签的主题/语言/布局重置（不反向广播，避免环）
onUiBroadcast((message) => {
  if (message.type === 'theme') {
    useUiStore.setState({ theme: message.value })
  } else if (message.type === 'language') {
    useUiStore.setState({ language: message.value })
  } else if (message.type === 'layout') {
    useUiStore.setState((state) => ({ layoutResetToken: state.layoutResetToken + 1 }))
  }
})
