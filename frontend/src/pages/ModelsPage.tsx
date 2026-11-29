/**
 * 模型页（Task 6 / spec fix-engine-install T2）：按引擎分区（So-VITS-SVC 模型目录、
 * Seed-VC checkpoint、YingMusic 权重、参考音色），展示 readiness/reasons/install_hint
 * 与最近推理诊断；零样本引擎支持在线安装（触发、步骤进度、失败重试、成功后自动刷新）。
 */
import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  Loader2,
  MinusCircle,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import {
  queryKeys,
  useEngineInstallStatusQuery,
  useEngineModelsQuery,
  useInstallEngineMutation,
  useSvcDiagnosticsQuery,
  useSvcEnginesQuery,
  useVoiceRefsQuery,
} from '@/api/queries'
import type { SvcEngine, SvcEngineModel } from '@/api/types'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { describeApiError } from '@/components/common/describeApiError'
import {
  extractInstallSteps,
  installStepLabelKey,
  installStepStatusLabelKey,
  isInstallableEngine,
} from '@/features/svc/install'
import { useI18n } from '@/i18n'
import type { Language } from '@/stores/uiStore'
import { cn } from '@/lib/cn'
import { PageShell } from './PageShell'

const ENGINE_ORDER = ['sovits_svc', 'seedvc', 'yingmusic'] as const

/**
 * 在线安装的确认句（必须写明会联网下载依赖与权重）。
 *
 * 说明：本批次禁改 `frontend/src/i18n/*`，故按语言就地提供该句，
 * 语义与 i18n 键等价；i18n 文件解锁后应迁回键 `models.installConfirmDesc`。
 */
const INSTALL_CONFIRM_SENTENCE: Record<Language, string> = {
  'zh-CN': '确认后会联网下载依赖与权重，耗时较长并占用磁盘空间。',
  'en-US':
    'Confirming downloads dependencies and weights over the network; it takes a while and uses disk space.',
}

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
      {!engine.ready && engine.install_hint ? (
        <>
          <p className="text-[10px] text-muted">{t('models.installManualHint')}</p>
          <CopyHint engine={engine} />
        </>
      ) : null}
    </div>
  )
}

function stepIcon(status: string) {
  if (status === 'ok' || status === 'done' || status === 'ready') {
    return <CheckCircle2 className="h-3 w-3 shrink-0 text-success" aria-hidden="true" />
  }
  if (status === 'running') {
    return <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" aria-hidden="true" />
  }
  if (status === 'failed' || status === 'error' || status === 'warned' || status === 'warn') {
    return <TriangleAlert className="h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
  }
  return <MinusCircle className="h-3 w-3 shrink-0 text-muted" aria-hidden="true" />
}

function InstallControls({ engine }: { engine: SvcEngine }) {
  const { t, language } = useI18n()
  const queryClient = useQueryClient()
  const statusQuery = useEngineInstallStatusQuery(engine.id)
  const installMutation = useInstallEngineMutation(engine.id)
  const task = statusQuery.data
  const status = task?.status ?? 'idle'
  const running = status === 'running'
  const steps = extractInstallSteps(task)
  const handledTaskRef = useRef<string | null>(null)
  // 在线安装是不可逆的耗时网络副作用（clone + pip + 下载权重），必须先经人类确认
  const [confirming, setConfirming] = useState(false)

  // 成功后刷新 engines / 当前引擎模型 / 旧版模型列表（按 task_id 去重，避免重复失效）。
  useEffect(() => {
    if (!task || task.status !== 'succeeded' || !task.task_id) return
    if (handledTaskRef.current === task.task_id) return
    handledTaskRef.current = task.task_id
    void queryClient.invalidateQueries({ queryKey: queryKeys.svcEngines() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.svcEngineModels(engine.id) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.svcModels() })
  }, [engine.id, queryClient, task])

  const label = running
    ? t('models.installRunning')
    : status === 'failed'
      ? t('models.installRetry')
      : status === 'succeeded'
        ? t('models.installReinstall')
        : t('models.install')

  return (
    <div className="mt-1 flex flex-col gap-1.5" data-testid={`install-controls-${engine.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={engine.ready ? 'secondary' : 'primary'}
          className="h-7 px-2 text-[11px]"
          loading={installMutation.isPending || running}
          disabled={running || confirming}
          iconLeft={<Download className="h-3 w-3" aria-hidden="true" />}
          aria-label={t('models.installAria', { name: engine.name })}
          data-testid={`install-button-${engine.id}`}
          onClick={() => setConfirming(true)}
        >
          {label}
        </Button>
        {status === 'succeeded' ? (
          <span
            className="inline-flex items-center gap-1 text-[10px] text-success"
            data-testid={`install-status-${engine.id}`}
          >
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            {t('models.installSucceeded')}
          </span>
        ) : null}
        {running ? (
          <span className="text-[10px] text-muted" data-testid={`install-status-${engine.id}`}>
            {t('models.installRunning')}
          </span>
        ) : null}
      </div>

      {confirming ? (
        <div
          role="alertdialog"
          aria-label={t('models.installAria', { name: engine.name })}
          data-testid={`install-confirm-${engine.id}`}
          className="rounded border border-warning/40 bg-warning/10 px-2 py-1.5"
        >
          <p
            className="break-words text-[10px] leading-4 text-warning"
            data-testid={`install-confirm-text-${engine.id}`}
          >
            {t('models.installAria', { name: engine.name })}？{INSTALL_CONFIRM_SENTENCE[language]}
          </p>
          <p className="mt-0.5 break-words text-[10px] leading-4 text-muted">
            {t('models.installStep.clone')} · {t('models.installStep.pip')} ·{' '}
            {t('models.installStep.weights')}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[10px]"
              onClick={() => setConfirming(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="h-6 px-1.5 text-[10px]"
              data-testid={`install-confirm-button-${engine.id}`}
              onClick={() => {
                setConfirming(false)
                installMutation.mutate(undefined)
              }}
            >
              {t('common.confirm')}
            </Button>
          </div>
        </div>
      ) : null}

      {installMutation.isError ? (
        <p role="alert" className="text-[11px] text-danger">
          {t('models.installFailed')}:{' '}
          {describeApiError(installMutation.error, t('models.installUnknownError'))}
        </p>
      ) : null}

      {status === 'failed' ? (
        <div
          role="alert"
          data-testid={`install-error-${engine.id}`}
          className="rounded border border-danger/40 bg-danger/10 px-2 py-1 text-[10px] text-danger"
        >
          <p className="break-words">
            {t('models.installFailed')}:{' '}
            {task?.error || t('models.installUnknownError')}
          </p>
          {typeof task?.exit_code === 'number' ? (
            <p className="font-mono">{t('models.installExitCode', { code: task.exit_code })}</p>
          ) : null}
        </div>
      ) : null}

      {steps.length > 0 ? (
        <div data-testid={`install-steps-${engine.id}`}>
          <p className="text-[10px] font-medium text-muted">{t('models.installSteps')}</p>
          <ul className="mt-0.5 flex flex-col gap-0.5" aria-label={t('models.installSteps')}>
            {steps.map((item) => {
              const labelKey = installStepLabelKey(item.step)
              const text =
                item.detail && labelKey === 'models.installStep.planned'
                  ? item.detail
                  : t(labelKey, { step: item.step })
              return (
                <li key={item.step} className="flex items-start gap-1 text-[10px] text-fg/80">
                  {stepIcon(item.status)}
                  <span className="min-w-0 flex-1 break-words">{text}</span>
                  <span className="shrink-0 text-muted">
                    {t(installStepStatusLabelKey(item.status), { status: item.status })}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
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
        {isInstallableEngine(engine) ? <InstallControls engine={engine} /> : null}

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
