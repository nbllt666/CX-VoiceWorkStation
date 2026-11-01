import type { ReactNode } from 'react'
import {
  Command,
  Languages,
  Moon,
  Music2,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Square,
  Sun,
} from 'lucide-react'
import { Button } from '@/components/ui'
import { isMockEnabled } from '@/api/http'
import { useHealthQuery } from '@/api/queries'
import { useI18n } from '@/i18n'
import { useComposerStore } from '@/stores/composerStore'
import { useUiStore } from '@/stores/uiStore'
import { cn } from '@/lib/cn'

export interface TopBarProps {
  onOpenPalette: () => void
  onToggleTheme: () => void
  onToggleLanguage: () => void
}

export function TopBar({ onOpenPalette, onToggleTheme, onToggleLanguage }: TopBarProps) {
  const { t, language } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const score = useComposerStore((state) => state.score)
  const draftId = useComposerStore((state) => state.draftId)
  const healthQuery = useHealthQuery()

  const projectName = score?.title ?? t('topbar.untitled')
  const healthOnline = Boolean(healthQuery.data)

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-accent/15 text-accent">
          <Music2 className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold tracking-wide text-fg">{t('app.title')}</p>
          <p className="hidden truncate text-[10px] text-muted sm:block">{t('app.subtitle')}</p>
        </div>
      </div>

      <div className="ml-2 hidden min-w-0 items-center gap-1.5 rounded-md border border-border bg-surface-2/60 px-2 py-1 sm:flex">
        <span className="text-[10px] uppercase tracking-wide text-muted">{t('topbar.project')}</span>
        <span className="max-w-[160px] truncate text-xs text-fg">{projectName}</span>
        {draftId ? (
          <span className="rounded bg-surface-3 px-1 py-0.5 font-mono text-[10px] text-muted">
            {draftId.slice(0, 8)}
          </span>
        ) : null}
      </div>

      <div className="mx-auto hidden items-center gap-1 lg:flex" title={t('transport.placeholder')}>
        <span className="mr-1 text-[10px] uppercase tracking-wide text-muted">
          {t('topbar.transport')}
        </span>
        <TransportButton label={t('transport.prev')}>
          <SkipBack className="h-3.5 w-3.5" aria-hidden="true" />
        </TransportButton>
        <TransportButton label={t('transport.play')}>
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        </TransportButton>
        <TransportButton label={t('transport.stop')}>
          <Square className="h-3.5 w-3.5" aria-hidden="true" />
        </TransportButton>
        <TransportButton label={t('transport.loop')}>
          <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
        </TransportButton>
        <TransportButton label={t('transport.next')}>
          <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
        </TransportButton>
        <span className="ml-1 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
          {t('transport.tempo')} {score?.bpm ?? 120}
        </span>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <span
          data-testid="health-badge"
          className={cn(
            'hidden items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] sm:flex',
            healthOnline
              ? 'border-success/40 bg-success/10 text-success'
              : healthQuery.isPending
                ? 'border-border bg-surface-2 text-muted'
                : 'border-danger/40 bg-danger/10 text-danger',
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              healthOnline ? 'bg-success' : healthQuery.isPending ? 'bg-muted' : 'bg-danger',
            )}
            aria-hidden="true"
          />
          {healthOnline
            ? t('topbar.health.online')
            : healthQuery.isPending
              ? t('topbar.health.checking')
              : t('topbar.health.offline')}
        </span>

        {isMockEnabled() ? (
          <span
            data-testid="mock-badge"
            className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10px] text-warning"
          >
            {t('topbar.mock')}
          </span>
        ) : null}

        <Button
          size="sm"
          variant="ghost"
          onClick={onOpenPalette}
          aria-label={t('topbar.commands')}
          title={t('command.hint')}
          iconLeft={<Command className="h-4 w-4" aria-hidden="true" />}
          className="px-2"
        >
          <span className="hidden xl:inline">Ctrl+K</span>
        </Button>

        <Button
          size="sm"
          variant="ghost"
          onClick={onToggleTheme}
          aria-label={t('topbar.theme')}
          title={t('topbar.theme')}
          className="px-2"
          iconLeft={
            theme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )
          }
        >
          <span className="sr-only">{t('topbar.theme')}</span>
        </Button>

        <Button
          size="sm"
          variant="ghost"
          onClick={onToggleLanguage}
          aria-label={t('topbar.language')}
          title={t('topbar.language')}
          className="px-2"
          iconLeft={<Languages className="h-4 w-4" aria-hidden="true" />}
        >
          <span className="text-[10px] font-semibold">{language === 'zh-CN' ? 'EN' : '中'}</span>
        </Button>
      </div>
    </header>
  )
}

function TransportButton({ label, children }: { label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="grid h-7 w-7 place-items-center rounded text-muted transition-colors hover:bg-surface-2 hover:text-fg"
    >
      {children}
    </button>
  )
}
