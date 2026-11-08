/**
 * 模型页（Task 6）：按引擎分区（So-VITS-SVC 模型目录、Seed-VC checkpoint、
 * YingMusic 权重、参考音色），展示 readiness/reasons/install_hint 与最近推理诊断。
 * 只读，不提供训练、删除或写入操作。
 */
import { useState } from 'react'
import { Activity, CheckCircle2, Copy, FolderOpen, RefreshCw, TriangleAlert } from 'lucide-react'
import {
  useEngineModelsQuery,
  useSvcDiagnosticsQuery,
  useSvcEnginesQuery,
  useVoiceRefsQuery,
} from '@/api/queries'
import type { SvcEngine, SvcEngineModel } from '@/api/types'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/cn'
import { PageShell } from './PageShell'

const ENGINE_ORDER = ['sovits_svc', 'seedvc', 'yingmusic'] as const

function modelLabel(model: SvcEngineModel): string {
  return model.name || model.path || model.id || '—'
}

function modelType(model: SvcEngineModel): string {
  if (model.type) return model.type
  if (model.g_model || model.d_model) return 'sovits'
  if (model.sha256) return 'weights'
  return 'model'
}

function CopyHint({ engine }: { engine: SvcEngine }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  return (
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
        onClick={async () => {
          try {
            await navigator.clipboard?.writeText(engine.install_hint)
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          } catch {
            // 剪贴板不可用：文本仍可手动选择复制
          }
        }}
      >
        {copied ? t('svc.copied') : t('svc.copy')}
      </Button>
    </div>
  )
}

function EngineReadiness({ engine }: { engine: SvcEngine }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted">
        <span className="font-mono">{engine.id}</span>
        <span>{t('svc.kindLabel')}: {engine.kind}</span>
        {engine.sdk_version ? <span className="font-mono">{engine.sdk_version}</span> : null}
        <span>{t('svc.modelsCount', { count: engine.models_count })}</span>
      </div>
      {!engine.ready && engine.reasons.length > 0 ? (
        <ul className="list-inside list-disc text-[10px] leading-4 text-warning" aria-label={t('svc.reasons')}>
          {engine.reasons.map((reason) => (
            <li key={reason} className="break-words">
              {reason}
            </li>
          ))}
        </ul>
      ) : null}
      {!engine.ready && engine.install_hint ? <CopyHint engine={engine} /> : null}
    </div>
  )
}

function EngineSection({ engine }: { engine: SvcEngine }) {
  const { t } = useI18n()
  const modelsQuery = useEngineModelsQuery(engine.id)
  const models = modelsQuery.data?.models ?? []

  return (
    <Panel
      title={engine.name}
      subtitle={t('models.engineSubtitle', { id: engine.id, count: models.length })}
      actions={
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium',
            engine.ready
              ? 'border-success/40 bg-success/10 text-success'
              : 'border-warning/40 bg-warning/10 text-warning',
          )}
          data-testid={`models-ready-${engine.id}`}
        >
          {engine.ready ? (
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          ) : (
            <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          )}
          {engine.ready ? t('svc.ready') : t('svc.notReady')}
        </span>
      }
    >
      <div className="flex flex-col gap-2">
        <EngineReadiness engine={engine} />

        {modelsQuery.isPending ? (
          <Loading label={t('common.loading')} />
        ) : modelsQuery.isError ? (
          <p role="alert" className="text-[11px] text-danger">
            {t('models.loadFailed')}: {describeApiError(modelsQuery.error, t('common.error'))}
          </p>
        ) : models.length === 0 ? (
          <p className="text-[11px] text-muted">{t('models.engineEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label={engine.name}>
            {models.map((model, index) => (
              <li
                key={`${model.id ?? model.path ?? index}`}
                className="rounded border border-border bg-surface-2/40 px-2 py-1.5"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-xs font-medium text-fg">{modelLabel(model)}</span>
                  <span className="rounded bg-surface-3 px-1 py-0.5 text-[10px] text-muted">
                    {modelType(model)}
                  </span>
                  {typeof model.exists === 'boolean' ? (
                    <span
                      className={cn(
                        'text-[10px]',
                        model.exists ? 'text-success' : 'text-warning',
                      )}
                    >
                      {model.exists ? t('models.exists') : t('models.missing')}
                    </span>
                  ) : null}
                </div>
                {model.path ? (
                  <p className="mt-0.5 break-all font-mono text-[10px] text-muted">{model.path}</p>
                ) : null}
                {model.g_model || model.d_model ? (
                  <p className="mt-0.5 font-mono text-[10px] text-muted">
                    G: {model.g_model ?? '—'} · D: {model.d_model ?? '—'}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}

/**
 * 模型页。
 */
export function ModelsPage() {
  const { t } = useI18n()
  const enginesQuery = useSvcEnginesQuery()
  const diagnosticsQuery = useSvcDiagnosticsQuery()
  const refsQuery = useVoiceRefsQuery()
  const engines = enginesQuery.data?.engines ?? []
  const ordered = ENGINE_ORDER.map((id) => engines.find((engine) => engine.id === id)).filter(
    (engine): engine is SvcEngine => Boolean(engine),
  )
  const extra = engines.filter((engine) => !(ENGINE_ORDER as readonly string[]).includes(engine.id))

  return (
    <PageShell
      title={t('models.title')}
      description={t('models.subtitle')}
      actions={
        <Button
          size="sm"
          variant="secondary"
          iconLeft={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          loading={enginesQuery.isFetching || diagnosticsQuery.isFetching}
          onClick={() => {
            void enginesQuery.refetch()
            void diagnosticsQuery.refetch()
          }}
        >
          {t('common.refresh')}
        </Button>
      }
    >
      {enginesQuery.isPending ? (
        <Panel title={t('models.title')}>
          <Loading label={t('common.loading')} />
        </Panel>
      ) : enginesQuery.isError ? (
        <Panel title={t('models.title')}>
          <Empty
            title={t('common.error')}
            description={describeApiError(enginesQuery.error, t('models.loadFailed'))}
            action={
              <Button size="sm" onClick={() => void enginesQuery.refetch()}>
                {t('common.retry')}
              </Button>
            }
          />
        </Panel>
      ) : (
        <>
          <div className="grid gap-3 xl:grid-cols-2">
            {[...ordered, ...extra].map((engine) => (
              <EngineSection key={engine.id} engine={engine} />
            ))}
          </div>

          <Panel
            title={t('models.voiceRefs')}
            subtitle={t('models.voiceRefsHint')}
            actions={
              <span className="text-[10px] text-muted">
                {t('models.count', { count: refsQuery.data?.items.length ?? 0 })}
              </span>
            }
          >
            {refsQuery.isPending ? (
              <Loading label={t('common.loading')} />
            ) : refsQuery.isError ? (
              <p role="alert" className="text-[11px] text-danger">
                {t('models.voiceRefsLoadFailed')}
              </p>
            ) : (refsQuery.data?.items.length ?? 0) === 0 ? (
              <Empty
                icon={<FolderOpen className="h-7 w-7" aria-hidden="true" />}
                title={t('models.voiceRefsEmpty')}
                description={t('models.voiceRefsEmptyDesc')}
              />
            ) : (
              <ul className="flex flex-col gap-1" aria-label={t('models.voiceRefs')}>
                {refsQuery.data?.items.map((card) => (
                  <li
                    key={card.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface-2/40 px-2 py-1.5"
                  >
                    <span className="truncate text-xs font-medium text-fg">{card.name}</span>
                    <span className="font-mono text-[10px] text-muted">
                      {card.id} · {t('voices.qualityScore', { score: Math.round(card.quality?.score ?? 0) })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel
            title={t('models.diagnostics')}
            subtitle={t('models.diagnosticsHint')}
            actions={
              <span className="inline-flex items-center gap-1 text-[10px] text-muted">
                <Activity className="h-3 w-3" aria-hidden="true" />
                {t('models.diagnosticsCount', {
                  count: diagnosticsQuery.data?.count ?? 0,
                  capacity: diagnosticsQuery.data?.capacity ?? 20,
                })}
              </span>
            }
          >
            {diagnosticsQuery.isPending ? (
              <Loading label={t('common.loading')} />
            ) : diagnosticsQuery.isError ? (
              <p role="alert" className="text-[11px] text-danger">
                {t('models.diagnosticsLoadFailed')}
              </p>
            ) : (diagnosticsQuery.data?.items.length ?? 0) === 0 ? (
              <Empty
                icon={<Activity className="h-7 w-7" aria-hidden="true" />}
                title={t('models.diagnosticsEmpty')}
                description={t('models.diagnosticsHint')}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[10px] uppercase tracking-wide text-muted">
                      <th className="px-2 py-1.5 font-medium">{t('models.engine')}</th>
                      <th className="px-2 py-1.5 font-medium">{t('models.status')}</th>
                      <th className="px-2 py-1.5 font-medium">{t('models.elapsed')}</th>
                      <th className="px-2 py-1.5 font-medium">{t('models.returncode')}</th>
                      <th className="px-2 py-1.5 font-medium">{t('models.finishedAt')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diagnosticsQuery.data?.items
                      .slice()
                      .reverse()
                      .map((item, index) => (
                        <tr
                          key={`${item.finished_at}-${index}`}
                          className="border-b border-border/70 last:border-0"
                        >
                          <td className="px-2 py-1.5 font-mono text-[10px] text-fg">{item.engine}</td>
                          <td
                            className={cn(
                              'px-2 py-1.5 text-[10px]',
                              item.status === 'success' ? 'text-success' : 'text-danger',
                            )}
                          >
                            {item.status}
                            {item.error_code ? ` · ${item.error_code}` : ''}
                          </td>
                          <td className="px-2 py-1.5 font-mono text-[10px] text-muted">
                            {Math.round(item.elapsed_ms)} ms
                          </td>
                          <td className="px-2 py-1.5 font-mono text-[10px] text-muted">
                            {item.returncode ?? '—'}
                          </td>
                          <td className="px-2 py-1.5 font-mono text-[10px] text-muted">
                            {item.finished_at}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </PageShell>
  )
}
