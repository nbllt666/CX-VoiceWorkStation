import {
  Command,
  Languages,
  Moon,
  Music2,
  Sun,
} from 'lucide-react'
import { Button } from '@/components/ui'
import { isMockEnabled } from '@/api/http'
import { useHealthQuery } from '@/api/queries'
import { useI18n } from '@/i18n'
import { useUiStore } from '@/stores/uiStore'
import { cn } from '@/lib/cn'

export interface TopBarProps {
  onOpenPalette: () => void
  onToggleTheme: () => void
  onToggleLanguage: () => void
}

/**
 * 全局顶栏：只保留品牌、健康、Mock、命令面板、主题、语言。
 * 工程名/草稿与走带属于作曲工作区，见 ComposeToolbar（spec 4.3）。
 */
export function TopBar({ onOpenPalette, onToggleTheme, onToggleLanguage }: TopBarProps) {
  const { t, language } = useI18n()
  const theme = useUiStore((state) => state.theme)
  const healthQuery = useHealthQuery()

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
