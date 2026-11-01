import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface PanelProps {
  title: string
  subtitle?: string
  actions?: ReactNode
  children: ReactNode
  className?: string
  contentClassName?: string
  padded?: boolean
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  contentClassName,
  padded = true,
}: PanelProps) {
  return (
    <section
      aria-label={title}
      className={cn('flex h-full min-h-0 w-full flex-col bg-surface text-fg', className)}
    >
      <header className="flex min-h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3 py-1.5">
        <div className="min-w-0">
          <h2 className="truncate text-xs font-semibold uppercase tracking-wide text-muted">
            {title}
          </h2>
          {subtitle ? <p className="truncate text-[11px] text-muted/80">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      <div
        className={cn(
          'min-h-0 flex-1 overflow-auto',
          padded && 'p-3',
          contentClassName,
        )}
      >
        {children}
      </div>
    </section>
  )
}
