import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { StateStorage } from 'zustand/middleware'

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
      setTheme: (theme) => set({ theme }),
      toggleTheme: () => set((state) => ({ theme: state.theme === 'dark' ? 'light' : 'dark' })),
      setLanguage: (language) => set({ language }),
      setShortcut: (actionId, combo) =>
        set((state) => ({ shortcuts: { ...state.shortcuts, [actionId]: combo } })),
      resetShortcuts: () => set({ shortcuts: {} }),
      resetLayout: () => set((state) => ({ layoutResetToken: state.layoutResetToken + 1 })),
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
