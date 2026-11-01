/**
 * 草稿校验面板：逐条展示 validate_draft 返回的错误。
 */
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react'
import { Button } from '@/components/ui'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'

export interface ValidationState {
  valid: boolean | null
  errors: string[]
  checking: boolean
}

export interface ValidationPanelProps {
  state: ValidationState
  onValidate: () => void
  disabled?: boolean
}

export function ValidationPanel({ state, onValidate, disabled = false }: ValidationPanelProps) {
  const { t } = useI18n()
  return (
    <section className="flex flex-col gap-2" aria-label={t('compose.validation')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          {t('compose.validation')}
        </h3>
        <Button
          size="sm"
          variant={state.valid === false ? 'danger' : 'secondary'}
          loading={state.checking}
          disabled={disabled}
          iconLeft={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
          onClick={onValidate}
        >
          {t('compose.validate')}
        </Button>
      </div>

      {state.valid === null ? (
        <p className="rounded border border-dashed border-border px-2 py-1.5 text-[10px] text-muted">
          {t('compose.noValidation')}
        </p>
      ) : state.valid ? (
        <p
          className="flex items-center gap-1.5 rounded border border-success/40 bg-success/10 px-2 py-1.5 text-[11px] text-success"
          role="status"
        >
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          {t('compose.validationOk')}
        </p>
      ) : (
        <div className="rounded border border-danger/40 bg-danger/10 p-2" role="alert">
          <p className="flex items-center gap-1.5 text-[11px] font-medium text-danger">
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            {t('compose.validationErrors', { count: state.errors.length })}
          </p>
          <ul
            className="mt-1.5 flex max-h-40 flex-col gap-1 overflow-auto pl-4"
            data-testid="validation-errors"
          >
            {state.errors.map((error, index) => (
              <li
                key={`${index}-${error}`}
                className={cn('list-decimal break-words font-mono text-[10px] leading-4 text-danger/90')}
              >
                {error}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
