import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface EmptyProps {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  className?: string
}

export function Empty({ icon, title, description, action, className }: EmptyProps) {
  return (
    <div
      className={cn(
        'flex h-full min-h-[120px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-surface-2/40 p-6 text-center',
        className,
      )}
    >
      {icon ? <div className="text-muted/80">{icon}</div> : null}
      <h3 className="text-sm font-medium text-fg">{title}</h3>
      {description ? (
        <p className="max-w-md text-xs leading-5 text-muted">{description}</p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  )
}
