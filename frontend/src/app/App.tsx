import { useCallback, useEffect, useRef, useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createQueryClient } from '@/api/queries'
import { isMockEnabled } from '@/api/http'
import { ToastViewport } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { useIsCompact } from '@/hooks/useMediaQuery'
import { useToastStore } from '@/stores/toastStore'
import { useUiStore } from '@/stores/uiStore'
import { CommandPalette } from './CommandPalette'
import { ErrorBoundary } from './ErrorBoundary'
import { TabNav } from './TabNav'
import { TopBar } from './TopBar'
import { Workspace } from './layout/Workspace'
import { TransportProvider } from '@/features/compose/music/TransportProvider'
import { useRestoreLastDraft } from '@/features/compose/useRestoreLastDraft'
import { useProjectStore } from '@/features/timeline/useProjectStore'
import { navigateToPage, pageHash, readPageFromLocation } from './routing'
import type { PageId } from './routing'
import { useGlobalShortcuts } from './shortcuts/useGlobalShortcuts'
import {
  ComposePage,
  CoverPage,
  DuetPage,
  LibraryPage,
  ModelsPage,
  ProtocolPage,
  SettingsPage,
  VoiceLibraryPage,
} from '@/pages'

const PAGE_COMPONENTS = {
  cover: CoverPage,
  duet: DuetPage,
  voices: VoiceLibraryPage,
  library: LibraryPage,
  models: ModelsPage,
  protocol: ProtocolPage,
  settings: SettingsPage,
} as const

function AppShell() {
  const { t, language } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const setTheme = useUiStore((state) => state.setTheme)
  const setLanguage = useUiStore((state) => state.setLanguage)
  const resetLayout = useUiStore((state) => state.resetLayout)
  const notify = useToastStore((state) => state.notify)
  const compact = useIsCompact()

  // 刷新/重开后载回上次编辑的草稿（本地记忆 draftId，草稿本体在服务端）
  useRestoreLastDraft()

  const [page, setPage] = useState<PageId>(() => readPageFromLocation())
  const [paletteOpen, setPaletteOpen] = useState(false)

  // 路由：hash 驱动，避免 /ui 静态托管依赖服务端 SPA fallback
  useEffect(() => {
    const sync = () => setPage(readPageFromLocation())
    if (!window.location.hash) {
      window.history.replaceState(null, '', pageHash(readPageFromLocation()))
    }
    window.addEventListener('hashchange', sync)
    window.addEventListener('popstate', sync)
    return () => {
      window.removeEventListener('hashchange', sync)
      window.removeEventListener('popstate', sync)
    }
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  // GN-004 F14：关页保护提升到壳层——时间线面板被 dockview 关闭时，
  // 面板内的 beforeunload 会随卸载失效，未保存的工程修改将静默丢失。
  const projectDirty = useProjectStore((state) => state.dirty)
  useEffect(() => {
    if (!projectDirty) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [projectDirty])

  const handleNavigate = useCallback((next: PageId) => {
    setPage(next)
    navigateToPage(next)
  }, [])

  const toggleTheme = useCallback(() => {
    const next = useUiStore.getState().theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    notify('success', t('toast.themeChanged', {
      theme: next === 'dark' ? t('settings.themeDark') : t('settings.themeLight'),
    }))
  }, [notify, setTheme, t])

  const toggleLanguage = useCallback(() => {
    const next = useUiStore.getState().language === 'zh-CN' ? 'en-US' : 'zh-CN'
    setLanguage(next)
    notify('success', t('toast.languageChanged'))
  }, [notify, setLanguage, t])

  const handleResetLayout = useCallback(() => {
    resetLayout()
    notify('success', t('toast.layoutReset'))
  }, [notify, resetLayout, t])

  useGlobalShortcuts(
    {
      palette: () => setPaletteOpen((open) => !open),
      'theme.toggle': toggleTheme,
      'language.toggle': toggleLanguage,
      'layout.reset': handleResetLayout,
      'tab.compose': () => handleNavigate('compose'),
      'tab.cover': () => handleNavigate('cover'),
      'tab.duet': () => handleNavigate('duet'),
      'tab.voices': () => handleNavigate('voices'),
      'tab.library': () => handleNavigate('library'),
      'tab.models': () => handleNavigate('models'),
      'tab.protocol': () => handleNavigate('protocol'),
      'tab.settings': () => handleNavigate('settings'),
    },
    !paletteOpen,
  )

  const PageComponent = page === 'compose' ? null : PAGE_COMPONENTS[page]

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg text-fg">
      <button
        type="button"
        onClick={() => document.getElementById('main')?.focus()}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[70] focus:rounded-md focus:bg-accent focus:px-3 focus:py-1.5 focus:text-xs focus:text-accent-fg"
      >
        {t('a11y.skip')}
      </button>

      <TopBar
        onOpenPalette={() => setPaletteOpen(true)}
        onToggleTheme={toggleTheme}
        onToggleLanguage={toggleLanguage}
      />
      <TabNav current={page} onNavigate={handleNavigate} />

      {isMockEnabled() ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center border-b border-warning/30 bg-warning/10 px-2 py-0.5 text-[10px] text-warning"
        >
          {t('mock.banner')}
        </div>
      ) : null}

      <main
        id="main"
        role="tabpanel"
        aria-labelledby={`tab-${page}`}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-hidden focus:outline-none"
      >
        {/* 页面区兜底：任一页面/面板渲染抛错时显示可读错误，而不是整页白屏 */}
        <ErrorBoundary resetKey={page} scope={t(`tabs.${page}` as TranslationKey)}>
          {page === 'compose' ? (
            <TransportProvider>
              {compact ? <ComposePage /> : <Workspace />}
            </TransportProvider>
          ) : (
            <div className="h-full overflow-auto p-3 sm:p-5">{PageComponent ? <PageComponent /> : null}</div>
          )}
        </ErrorBoundary>
      </main>

      <ToastViewport />
      <CommandPalette
        open={paletteOpen}
        current={page}
        onClose={() => setPaletteOpen(false)}
        onNavigate={handleNavigate}
        onToggleTheme={toggleTheme}
        onToggleLanguage={toggleLanguage}
        onResetLayout={handleResetLayout}
      />
    </div>
  )
}

export function App() {
  const clientRef = useRef<ReturnType<typeof createQueryClient> | null>(null)
  if (!clientRef.current) {
    clientRef.current = createQueryClient()
  }

  return (
    <QueryClientProvider client={clientRef.current}>
      <AppShell />
    </QueryClientProvider>
  )
}
