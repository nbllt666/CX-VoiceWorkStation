import type { KeyboardEvent } from 'react'
import { Boxes, Library, Mic2, MicVocal, Music2, Radio, Settings, Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { PAGES } from './routing'
import type { PageId } from './routing'

const ICONS: Record<PageId, LucideIcon> = {
  compose: Music2,
  cover: Mic2,
  duet: Users,
  voices: MicVocal,
  library: Library,
  models: Boxes,
  protocol: Radio,
  settings: Settings,
}

export interface TabNavProps {
  current: PageId
  onNavigate: (page: PageId) => void
}

export function TabNav({ current, onNavigate }: TabNavProps) {
  const { t } = useI18n()

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') {
      return
    }
    event.preventDefault()
    const index = PAGES.indexOf(current)
    let nextIndex = index
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % PAGES.length
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + PAGES.length) % PAGES.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = PAGES.length - 1
    const next = PAGES[nextIndex]
    onNavigate(next)
    document.getElementById(`tab-${next}`)?.focus()
  }

  return (
    <nav
      role="tablist"
      aria-label={t('a11y.navigation')}
      onKeyDown={handleKeyDown}
      className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-surface-2/60 px-2"
    >
      {PAGES.map((page) => {
        const Icon = ICONS[page]
        const active = page === current
        return (
          <button
            key={page}
            id={`tab-${page}`}
            role="tab"
            type="button"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onNavigate(page)}
            className={cn(
              'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors',
              active
                ? 'bg-accent text-accent-fg shadow-sm'
                : 'text-muted hover:bg-surface-3 hover:text-fg',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {t(`tabs.${page}` as const)}
          </button>
        )
      })}
    </nav>
  )
}
