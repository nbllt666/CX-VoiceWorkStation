/**
 * SVC 引擎选择器：就绪徽标 + 未就绪禁用 + 原因（reasons）+ 可复制安装提示。
 *
 * 引擎数据来自 GET /api/svc/engines；未就绪引擎仍展示原因与 install_hint，
 * 但下拉项禁用，调用方据此禁用提交。
 */
import { useId, useState } from 'react'
import { CheckCircle2, Copy, RefreshCw, TriangleAlert } from 'lucide-react'
import { useSvcEnginesQuery } from '@/api/queries'
import type { SvcEngine } from '@/api/types'
import { Button, Loading } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'

export interface EngineSelectProps {
  value: string
  onChange: (engineId: string) => void
  id?: string
  label?: string
  disabled?: boolean
  allowEmpty?: boolean
  emptyLabel?: string
  /** 测试/复用：外部注入引擎列表（缺省内部查询）。 */
  engines?: SvcEngine[]
  loading?: boolean
}

export function isEngineReady(engine: SvcEngine | undefined | null): boolean {
  return Boolean(engine?.ready)
}

export function isZeroShot(engine: SvcEngine | undefined | null): boolean {
  return engine?.kind === 'zero_shot'
}

export function EngineSelect({
  value,
  onChange,
  id,
  label,
  disabled = false,
  allowEmpty = false,
  emptyLabel,
  engines,
  loading,
}: EngineSelectProps) {
  const { t } = useI18n()
  const generatedId = useId()
  const selectId = id ?? generatedId
  const reasonsId = `${selectId}-reasons`
  const injected = engines !== undefined
  const query = useSvcEnginesQuery(!injected)
  const data = engines ?? query.data?.engines ?? []
  const isLoading = loading ?? (injected ? false : query.isPending)
  const isError = !injected && query.isError
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const copyHint = async (engine: SvcEngine) => {
    try {
      await navigator.clipboard?.writeText(engine.install_hint)
      setCopiedId(engine.id)
      window.setTimeout(() => setCopiedId((current) => (current === engine.id ? null : current)), 1500)
    } catch {
      // 剪贴板不可用时保留文本可见，供手动复制
    }
  }

  const selected = data.find((engine) => engine.id === value)

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="engine-select">
      <label htmlFor={selectId} className="text-xs font-medium text-muted">
        {label ?? t('svc.engineLabel')}
      </label>

      {isLoading ? (
        <Loading label={t('common.loading')} />
      ) : isError ? (
        <div className="rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5">
          <p role="alert" className="break-words text-[11px] text-danger">
            {t('svc.loadFailed')}: {describeApiError(query.error, t('common.error'))}
          </p>
          {!injected ? (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1 h-6 px-1.5 text-[10px]"
              iconLeft={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
              onClick={() => void query.refetch()}
            >
              {t('common.retry')}
            </Button>
          ) : null}
        </div>
      ) : data.length === 0 ? (
        <p className="text-[11px] text-muted">{t('svc.noEngines')}</p>
      ) : (
        <>
          <select
            id={selectId}
            value={value}
            disabled={disabled}
            aria-describedby={selected && !selected.ready ? reasonsId : undefined}
            className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg disabled:cursor-not-allowed disabled:opacity-60"
            onChange={(event) => onChange(event.target.value)}
          >
            {allowEmpty ? <option value="">{emptyLabel ?? t('svc.engineAuto')}</option> : null}
            {data.map((engine) => (
              <option key={engine.id} value={engine.id} disabled={!engine.ready}>
                {engine.name}
                {engine.ready ? ` · ${t('svc.ready')}` : ` · ${t('svc.notReady')}`}
              </option>
            ))}
          </select>

          <ul className="flex flex-col gap-1" aria-label={t('svc.engineStatus')}>
            {data.map((engine) => {
              const ready = engine.ready
              return (
                <li
                  key={engine.id}
                  data-testid={`engine-status-${engine.id}`}
                  className={cn(
                    'rounded border px-2 py-1.5',
                    ready
                      ? 'border-border bg-surface-2/40'
                      : 'border-warning/40 bg-warning/10',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-fg">{engine.name}</span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] font-medium',
                        ready ? 'bg-success/15 text-success' : 'bg-warning/20 text-warning',
                      )}
                      data-testid={`engine-badge-${engine.id}`}
                    >
                      {ready ? (
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                      )}
                      {ready ? t('svc.ready') : t('svc.notReady')}
                    </span>
                    {engine.sdk_version ? (
                      <span className="font-mono text-[10px] text-muted">{engine.sdk_version}</span>
                    ) : null}
                    <span className="text-[10px] text-muted">
                      {t('svc.modelsCount', { count: engine.models_count })}
                    </span>
                  </div>

                  {!ready && engine.reasons.length > 0 ? (
                    <ul
                      id={engine.id === value ? reasonsId : undefined}
                      className="mt-1 list-inside list-disc text-[10px] leading-4 text-muted"
                      aria-label={t('svc.reasons')}
                    >
                      {engine.reasons.map((reason) => (
                        <li key={reason} className="break-words">
                          {reason}
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {!ready && engine.install_hint ? (
                    <div className="mt-1 flex items-start gap-1">
                      <code className="min-w-0 flex-1 break-all rounded bg-surface px-1.5 py-1 font-mono text-[10px] text-fg/80">
                        {engine.install_hint}
                      </code>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 shrink-0 px-1.5 text-[10px]"
                        aria-label={t('svc.copyHint', { name: engine.name })}
                        iconLeft={<Copy className="h-3 w-3" aria-hidden="true" />}
                        onClick={() => void copyHint(engine)}
                      >
                        {copiedId === engine.id ? t('svc.copied') : t('svc.copy')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
