import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Users, Zap } from 'lucide-react'
import { duetApi } from '@/api/duet'
import { useDuetCapabilityQuery, useSvcModelsQuery } from '@/api/queries'
import type { AudioUploadResult, DuetTask } from '@/api/types'
import { Button, Empty, Input, Loading, Panel, Slider } from '@/components/ui'
import { AudioUploader } from '@/components/audio/AudioUploader'
import { DuetTaskPanel } from '@/components/duet/DuetTaskProgress'
import { describeApiError, isServiceUnavailable } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { useToastStore } from '@/stores/toastStore'
import { PageShell } from './PageShell'
import { cn } from '@/lib/cn'

const DUET_TASK_KEY = 'vws-duet-task'

/**
 * 双人合唱页（T8）：参数 → 提交 → 轮询六阶段进度/实际 transpose → 成品播放。
 * 分离未就绪时禁用提交并展示 503 指引（能力端点与提交错误双通道）。
 */
export function DuetPage() {
  const { t } = useI18n()
  const notify = useToastStore((state) => state.notify)

  const capability = useDuetCapabilityQuery()
  const modelsQuery = useSvcModelsQuery()
  const models = modelsQuery.data?.models ?? []

  const [audio, setAudio] = useState<AudioUploadResult | null>(null)
  const [modelA, setModelA] = useState('')
  const [modelB, setModelB] = useState('')
  const [transposeA, setTransposeA] = useState(0)
  const [transposeB, setTransposeB] = useState(0)
  const [autoTranspose, setAutoTranspose] = useState(true)
  const [queryA, setQueryA] = useState('')
  const [queryB, setQueryB] = useState('')
  const [gainA, setGainA] = useState(1)
  const [gainB, setGainB] = useState(1)
  const [accompanimentGain, setAccompanimentGain] = useState(0.8)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const separationReady = capability.data?.separation_ready === true
  const capabilityHint = capability.data?.hint

  const createMutation = useMutation({
    mutationFn: () => {
      if (!audio) throw new Error(t('duet.audioNeeded'))
      return duetApi.create({
        audio_path: audio.audio_path,
        model_a: modelA || null,
        model_b: modelB || null,
        transpose_a: autoTranspose ? null : transposeA,
        transpose_b: autoTranspose ? null : transposeB,
        auto_transpose: autoTranspose,
        query_a: queryA.trim() || null,
        query_b: queryB.trim() || null,
        gain_a: gainA,
        gain_b: gainB,
        accompaniment_gain: accompanimentGain,
      })
    },
    onSuccess: (response) => {
      setSubmitError(null)
      setTaskId(response.task_id)
      notify('success', t('duet.taskCreated'), response.task_id)
    },
    onError: (error) => {
      setSubmitError(describeApiError(error, t('duet.submitFailed')))
    },
  })

  const taskQuery = useQuery({
    queryKey: [DUET_TASK_KEY, taskId],
    queryFn: () => duetApi.getTask(taskId as string),
    enabled: Boolean(taskId),
    refetchInterval: (query) => {
      const data = query.state.data as DuetTask | undefined
      if (!data) return 2_000
      return data.status === 'completed' || data.status === 'failed' ? false : 2_000
    },
  })

  const submitDisabled = !audio || !separationReady || createMutation.isPending
  const showSeparationGuidance =
    (capability.isSuccess && !separationReady) || isServiceUnavailable(createMutation.error)

  return (
    <PageShell title={t('duet.title')} description={t('duet.subtitle')}>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title={t('duet.title')} subtitle={t('duet.subtitle')}>
          <div className="flex flex-col gap-3">
            <AudioUploader
              onUploaded={(result) => {
                setAudio(result)
                createMutation.reset()
                setSubmitError(null)
              }}
            />

            <div className="grid gap-2 sm:grid-cols-2">
              <ModelSelect
                id="duet-model-a"
                label={t('duet.modelA')}
                value={modelA}
                models={models}
                emptyLabel={t('duet.modelOptional')}
                onChange={setModelA}
              />
              <ModelSelect
                id="duet-model-b"
                label={t('duet.modelB')}
                value={modelB}
                models={models}
                emptyLabel={t('duet.modelOptional')}
                onChange={setModelB}
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                id="duet-auto-transpose"
                type="checkbox"
                checked={autoTranspose}
                onChange={(event) => setAutoTranspose(event.target.checked)}
                className="h-3.5 w-3.5 accent-accent"
              />
              <label htmlFor="duet-auto-transpose" className="text-xs text-fg">
                {t('duet.autoTranspose')}
              </label>
              <span className="text-[10px] text-muted">
                {autoTranspose ? t('duet.autoTransposeHint') : t('duet.manualTransposeHint')}
              </span>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                label={t('duet.transposeA')}
                type="number"
                min={-24}
                max={24}
                value={transposeA}
                disabled={autoTranspose}
                onChange={(event) => setTransposeA(Number(event.target.value) || 0)}
              />
              <Input
                label={t('duet.transposeB')}
                type="number"
                min={-24}
                max={24}
                value={transposeB}
                disabled={autoTranspose}
                onChange={(event) => setTransposeB(Number(event.target.value) || 0)}
              />
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                label={t('duet.queryA')}
                placeholder={t('duet.queryPlaceholder')}
                value={queryA}
                hint={t('duet.queryHint')}
                onChange={(event) => setQueryA(event.target.value)}
              />
              <Input
                label={t('duet.queryB')}
                placeholder={t('duet.queryPlaceholder')}
                value={queryB}
                hint={t('duet.queryHint')}
                onChange={(event) => setQueryB(event.target.value)}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Slider
                label={t('duet.gainA')}
                value={gainA}
                min={0}
                max={2}
                step={0.05}
                valueText={gainA.toFixed(2)}
                onChange={setGainA}
              />
              <Slider
                label={t('duet.gainB')}
                value={gainB}
                min={0}
                max={2}
                step={0.05}
                valueText={gainB.toFixed(2)}
                onChange={setGainB}
              />
              <Slider
                label={t('duet.accompanimentGain')}
                value={accompanimentGain}
                min={0}
                max={2}
                step={0.05}
                valueText={accompanimentGain.toFixed(2)}
                onChange={setAccompanimentGain}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                loading={createMutation.isPending}
                disabled={submitDisabled}
                iconLeft={<Users className="h-4 w-4" aria-hidden="true" />}
                onClick={() => createMutation.mutate()}
                title={
                  !audio
                    ? t('duet.audioNeeded')
                    : !separationReady
                      ? capabilityHint ?? t('duet.notReadyTitle')
                      : undefined
                }
              >
                {createMutation.isPending ? t('duet.submitting') : t('duet.submit')}
              </Button>
              {!audio ? (
                <span className="text-[10px] text-warning">{t('duet.audioNeeded')}</span>
              ) : null}
            </div>

            {submitError ? (
              <p
                role="alert"
                className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
              >
                {t('duet.submitFailed')}: {submitError}
              </p>
            ) : null}

            {showSeparationGuidance ? (
              <div className="rounded-md border border-warning/50 bg-warning/10 p-2.5">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-warning">
                  <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('duet.notReadyTitle')}
                </p>
                <p className="mt-1 break-words text-[10px] leading-4 text-muted">
                  {capabilityHint ?? t('duet.notReadyDesc')}
                </p>
              </div>
            ) : null}
          </div>
        </Panel>

        <div className="flex flex-col gap-3">
          <Panel title={t('duet.capability')}>
            {capability.isPending ? (
              <Loading label={t('common.loading')} />
            ) : capability.isError ? (
              <Empty
                icon={<Zap className="h-7 w-7" aria-hidden="true" />}
                title={t('duet.capabilityLoadFailed')}
                description={describeApiError(capability.error, t('duet.hint'))}
                action={
                  <Button size="sm" onClick={() => void capability.refetch()}>
                    {t('common.retry')}
                  </Button>
                }
              />
            ) : (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2/50 px-2.5 py-2">
                  <span className="text-xs text-muted">{t('duet.capability')}</span>
                  <span
                    className={cn(
                      'flex items-center gap-1.5 text-xs font-medium',
                      separationReady ? 'text-success' : 'text-warning',
                    )}
                  >
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        separationReady ? 'bg-success' : 'bg-warning',
                      )}
                      aria-hidden="true"
                    />
                    {separationReady ? t('duet.ready') : t('duet.notReady')}
                  </span>
                </div>
                <p className="break-words text-[10px] leading-4 text-muted">
                  {capabilityHint ?? t('duet.hint')}
                </p>
                {capability.data?.note ? (
                  <p className="break-words text-[10px] leading-4 text-muted/80">
                    {capability.data.note}
                  </p>
                ) : null}
              </div>
            )}
          </Panel>

          <DuetTaskPanel
            taskId={taskId}
            task={taskQuery.data}
            isPending={taskQuery.isPending}
            error={
              taskQuery.isError
                ? describeApiError(taskQuery.error, t('duet.taskMissing'))
                : null
            }
            onRetry={() => void taskQuery.refetch()}
          />
        </div>
      </div>
    </PageShell>
  )
}

interface ModelSelectProps {
  id: string
  label: string
  value: string
  models: Array<{ name: string; path: string }>
  emptyLabel: string
  onChange: (value: string) => void
}

function ModelSelect({ id, label, value, models, emptyLabel, onChange }: ModelSelectProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg"
      >
        <option value="">{emptyLabel}</option>
        {models.map((model) => (
          <option key={model.path} value={model.path}>
            {model.name}
          </option>
        ))}
      </select>
    </div>
  )
}
