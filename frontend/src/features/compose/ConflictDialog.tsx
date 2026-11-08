/**
 * 编辑冲突（HTTP 409）弹窗：必须给出「刷新（放弃本地）」与「放弃修改」两个出口，
 * 不允许静默丢失用户上下文。
 */
import { AlertTriangle, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui'
import { useI18n } from '@/i18n'

export interface ConflictDialogProps {
  open: boolean
  refreshing?: boolean
  onRefresh: () => void
  onDiscard: () => void
}

export function ConflictDialog({
  open,
  refreshing = false,
  onRefresh,
  onDiscard,
}: ConflictDialogProps) {
  const { t } = useI18n()
  if (!open) return null

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('compose.conflictTitle')}
        data-testid="conflict-dialog"
        className="w-full max-w-md rounded-lg border border-warning/40 bg-surface p-4 shadow-xl"
      >
        <h2 className="flex items-center gap-2 text-sm font-semibold text-warning">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          {t('compose.conflictTitle')}
        </h2>
        <p className="mt-2 text-[11px] leading-5 text-muted">{t('compose.conflictDesc')}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={refreshing}>
            {t('compose.conflictDiscard')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={onRefresh}
            disabled={refreshing}
            iconLeft={
              refreshing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : undefined
            }
          >
            {refreshing ? t('compose.conflictRefreshing') : t('compose.conflictRefresh')}
          </Button>
        </div>
      </div>
    </div>
  )
}
