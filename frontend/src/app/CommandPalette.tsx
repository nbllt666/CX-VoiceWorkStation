import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Languages, Moon, RotateCcw, Search, Square, Sun, X } from 'lucide-react'
import { useI18n } from '@/i18n'
import { useUiStore } from '@/stores/uiStore'
import { PAGES } from './routing'
import type { PageId } from './routing'
import { resolveBindings } from './shortcuts/registry'
import { cn } from '@/lib/cn'

export interface CommandPaletteProps {
  open: boolean
  current: PageId
  onClose: () => void
  onNavigate: (page: PageId) => void
  onToggleTheme: () => void
  onToggleLanguage: () => void
  onResetLayout: () => void
}

interface CommandItem {
  id: string
  label: string
  hint: string
  combo?: string
  icon: typeof Search
  run: () => void
}

export function CommandPalette({
  open,
  current,
  onClose,
  onNavigate,
  onToggleTheme,
  onToggleLanguage,
  onResetLayout,
}: CommandPaletteProps) {
  const { t, language } = useI18n()
  const overrides = useUiStore((state) => state.shortcuts)
  const theme = useUiStore((state) => state.theme)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<Element | null>(null)
  const bindings = useMemo(() => resolveBindings(overrides), [overrides])

  const commands = useMemo<CommandItem[]>(() => {
    const tabCommands: CommandItem[] = PAGES.map((page) => ({
      id: `tab-${page}`,
      label: t('command.go', { tab: t(`tabs.${page}` as const) }),
      hint: t(`tabs.${page}` as const),
      combo: bindings[`tab.${page}` as keyof typeof bindings],
      icon: Search,
      run: () => onNavigate(page),
    }))
    return [
      ...tabCommands,
      {
        id: 'theme',
        label: t('command.theme'),
        hint: theme === 'dark' ? t('settings.themeLight') : t('settings.themeDark'),
        combo: bindings['theme.toggle'],
        icon: theme === 'dark' ? Sun : Moon,
        run: onToggleTheme,
      },
      {
        id: 'language',
        label: t('command.language'),
        hint: language === 'zh-CN' ? 'English' : '简体中文',
        combo: bindings['language.toggle'],
        icon: Languages,
        run: onToggleLanguage,
      },
      {
        id: 'layout',
        label: t('command.resetLayout'),
        hint: t('settings.layout'),
        combo: bindings['layout.reset'],
        icon: RotateCcw,
        run: onResetLayout,
      },
      {
        id: 'close',
        label: t('command.close'),
        hint: t('command.hint'),
        combo: 'Escape',
        icon: Square,
        run: onClose,
      },
    ]
  }, [bindings, language, onClose, onNavigate, onResetLayout, onToggleLanguage, onToggleTheme, t, theme])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return commands
    return commands.filter(
      (command) =>
        command.label.toLowerCase().includes(needle) || command.hint.toLowerCase().includes(needle),
    )
  }, [commands, query])

  useEffect(() => {
    if (!open) return
    previousFocus.current = document.activeElement
    setQuery('')
    setActiveIndex(0)
    const timer = setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      clearTimeout(timer)
      if (previousFocus.current instanceof HTMLElement) previousFocus.current.focus()
    }
  }, [open])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    if (!open) return
    const item = filtered[activeIndex]
    if (!item) return
    document.getElementById(`command-item-${item.id}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, filtered, open])

  useEffect(() => {
    if (!open) return
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [open, onClose])

  if (!open) return null

  const runCommand = (command: CommandItem | undefined) => {
    if (!command) return
    command.run()
    if (command.id !== 'close') onClose()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (filtered.length ? (index + 1) % filtered.length : 0))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (filtered.length ? (index - 1 + filtered.length) % filtered.length : 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      runCommand(filtered[activeIndex])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'Tab') {
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable || focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]"
      onMouseDown={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="command-palette-title"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-pop"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <h2 id="command-palette-title" className="sr-only">
            {t('command.title')}
          </h2>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('command.placeholder')}
            aria-label={t('command.placeholder')}
            aria-controls="command-list"
            aria-activedescendant={
              filtered[activeIndex] ? `command-item-${filtered[activeIndex].id}` : undefined
            }
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-fg placeholder:text-muted/70 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <ul id="command-list" role="listbox" aria-label={t('command.title')} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-xs text-muted">{t('command.noResults')}</li>
          ) : (
            filtered.map((command, index) => {
              const Icon = command.icon
              const selected = index === activeIndex
              return (
                <li
                  key={command.id}
                  id={`command-item-${command.id}`}
                  role="option"
                  aria-selected={selected}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => runCommand(command)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs',
                      selected ? 'bg-accent/15 text-fg' : 'text-muted hover:bg-surface-2',
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5', selected ? 'text-accent' : 'text-muted')} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{command.label}</span>
                    <span className="max-w-[40%] truncate text-[10px] text-muted/80">{command.hint}</span>
                    {command.combo ? (
                      <span className="shrink-0 rounded border border-border bg-surface-2 px-1 py-0.5 font-mono text-[10px] text-muted">
                        {command.combo}
                      </span>
                    ) : null}
                  </button>
                </li>
              )
            })
          )}
        </ul>

        <div className="flex items-center justify-between border-t border-border px-3 py-1.5 text-[10px] text-muted">
          <span>{t('command.hint')}</span>
          <span className="font-mono">
            {current} · {filtered.length}
          </span>
        </div>
      </div>
    </div>
  )
}
