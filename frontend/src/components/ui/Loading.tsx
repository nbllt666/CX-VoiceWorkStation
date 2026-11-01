import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/cn'

export interface LoadingProps {
  label?: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

const SIZES = { sm: 'h-4 w-4', md: 'h-6 w-6', lg: 'h-8 w-8' } as const

export function Loading({ label, size = 'md', className }: LoadingProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('flex items-center justify-center gap-2 text-muted', className)}
    >
      <Loader2 className={cn('animate-spin', SIZES[size])} aria-hidden="true" />
      {label ? <span className="text-xs">{label}</span> : <span className="sr-only">{label ?? 'Loading'}</span>}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-md bg-surface-3/70', className)}
    />
  )
}
