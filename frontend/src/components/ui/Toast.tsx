import { CheckCircle2, Info, TriangleAlert, X, XCircle } from 'lucide-react'
import { useI18n } from '@/i18n'
import { useToastStore } from '@/stores/toastStore'
import type { ToastKind } from '@/stores/toastStore'
import { cn } from '@/lib/cn'

const ICONS: Record<ToastKind, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  error: XCircle,
}

const TONE: Record<ToastKind, string> = {
  info: 'border-border text-fg',
  success: 'border-success/40 text-fg',
  warning: 'border-warning/50 text-fg',
  error: 'border-danger/50 text-fg',
}

const ICON_TONE: Record<ToastKind, string> = {
  info: 'text-accent',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-danger',
}

export function ToastViewport() {
  const { t } = useI18n()
  const toasts = useToastStore((state) => state.toasts)
  const dismiss = useToastStore((state) => state.dismiss)

  if (toasts.length === 0) return null

  return (
    <div
      role="region"
      aria-label={t('a11y.toast')}
      className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const Icon = ICONS[toast.kind]
        return (
          <div
            key={toast.id}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-surface p-3 shadow-pop',
              TONE[toast.kind],
            )}
          >
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', ICON_TONE[toast.kind])} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold">{toast.title}</p>
              {toast.message ? (
                <p className="mt-0.5 break-words text-[11px] leading-4 text-muted">{toast.message}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label={t('a11y.closeToast')}
              className="rounded p-0.5 text-muted transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
