import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Users, Zap } from 'lucide-react'
import { duetApi } from '@/api/duet'
import { isApiError } from '@/api/http'
import { useDuetCapabilityQuery, useSvcEnginesQuery, useSvcModelsQuery } from '@/api/queries'
import type { AudioUploadResult, DuetTask, SvcEngine, SvcModel } from '@/api/types'
import { Button, Empty, Input, Loading, Panel, Slider } from '@/components/ui'
import { AudioUploader } from '@/components/audio/AudioUploader'
import { DuetTaskPanel } from '@/components/duet/DuetTaskProgress'
import { EngineSelect, isZeroShot } from '@/components/svc/EngineSelect'
import { VoiceRefSelect } from '@/components/svc/VoiceRefSelect'
import type { VoiceRefChoice } from '@/components/svc/VoiceRefSelect'
import { describeApiError, isServiceUnavailable } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import { useToastStore } from '@/stores/toastStore'
import { PageShell } from './PageShell'
import { cn } from '@/lib/cn'

const DUET_TASK_KEY = 'vws-duet-task'

/** 合唱任务轮询基线间隔（与原 2s 一致） */
export const DUET_POLL_BASE_MS = 2_000
/** 无任务快照时的退避上限 */
export const DUET_POLL_MAX_MS = 20_000
/** 连续失败上限：达到后停止轮询，交由面板「重试」恢复 */
export const DUET_POLL_MAX_FAILURES = 6

/**
 * 404 视为终态：`duet_pipeline` 的任务只存内存（后端重启即丢），
 * 继续 2s 轮询只会无限 404，没有任何恢复可能。
 */
export function isDuetTaskGone(error: unknown): boolean {
  return isApiError(error) && error.status === 404
}

export interface DuetPollState {
  status?: DuetTask['status']
  hasData: boolean
  error?: unknown
  /** React Query 的连续抓取失败次数（成功一次即清零） */
  failureCount?: number
}

/**
 * 合唱任务轮询间隔决策（纯函数，便于单测）。
 *
 * - 404 / 已完成 / 已失败 → `false`（终态，停止轮询）；
 * - 已有任务快照 → 基线 2s；
 * - 尚无快照（首次抓取失败/后端未返回）→ 指数退避 2s→20s，连续失败达上限即停。
 */
export function duetPollInterval(state: DuetPollState): number | false {
  if (isDuetTaskGone(state.error)) return false
  if (state.status === 'completed' || state.status === 'failed') return false
  if (state.hasData) return DUET_POLL_BASE_MS
  const failures = Math.max(0, state.failureCount ?? 0)
  if (failures >= DUET_POLL_MAX_FAILURES) return false
  return Math.min(DUET_POLL_BASE_MS * 2 ** failures, DUET_POLL_MAX_MS)
}

interface VoiceRefChoiceState {
  voiceRefId: string
  referenceAudioPath: string
}

const EMPTY_VOICE_REF: VoiceRefChoice = { voiceRefId: '', referenceAudioPath: '' }

function routeZeroShot(engine: SvcEngine | undefined): boolean {
  return isZeroShot(engine)
}

function missingVoiceRef(engine: SvcEngine | undefined, voiceRef: VoiceRefChoiceState): boolean {
  return routeZeroShot(engine) && !voiceRef.voiceRefId && !voiceRef.referenceAudioPath
}

/**
 * 双人合唱页（T8 + Task 6）：参数 → 提交 → 轮询六阶段进度/实际 transpose → 成品播放。
 * 分离未就绪、引擎未就绪或零样本缺音色时禁用提交并给出指引。
 */
export function DuetPage() {
  const { t } = useI18n()
  const notify = useToastStore((state) => state.notify)

  const capability = useDuetCapabilityQuery()
  const modelsQuery = useSvcModelsQuery()
  const enginesQuery = useSvcEnginesQuery()
  const models = modelsQuery.data?.models ?? []
  const engines = enginesQuery.data?.engines ?? []

  const [audio, setAudio] = useState<AudioUploadResult | null>(null)
  const [engineAId, setEngineAId] = useState('')
  const [engineBId, setEngineBId] = useState('')
  const [modelA, setModelA] = useState('')
  const [modelB, setModelB] = useState('')
  const [voiceRefA, setVoiceRefA] = useState<VoiceRefChoiceState>(EMPTY_VOICE_REF)
  const [voiceRefB, setVoiceRefB] = useState<VoiceRefChoiceState>(EMPTY_VOICE_REF)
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
  const defaultEngine = enginesQuery.data?.default_engine || 'sovits_svc'
  const engineA = engines.find((engine) => engine.id === (engineAId || defaultEngine))
  const engineB = engines.find((engine) => engine.id === (engineBId || defaultEngine))
  const engineNotReady = Boolean((engineA && !engineA.ready) || (engineB && !engineB.ready))
  const zeroShotMissing = missingVoiceRef(engineA, voiceRefA) || missingVoiceRef(engineB, voiceRefB)

  const createMutation = useMutation({
    mutationFn: () => {
      if (!audio) throw new Error(t('duet.audioNeeded'))
      return duetApi.create({
        audio_path: audio.audio_path,
        model_a: routeZeroShot(engineA) ? null : modelA || null,
        model_b: routeZeroShot(engineB) ? null : modelB || null,
        transpose_a: autoTranspose ? null : transposeA,
        transpose_b: autoTranspose ? null : transposeB,
        auto_transpose: autoTranspose,
        query_a: queryA.trim() || null,
        query_b: queryB.trim() || null,
        gain_a: gainA,
        gain_b: gainB,
        accompaniment_gain: accompanimentGain,
        engine_a: engineA?.id ?? defaultEngine,
        engine_b: engineB?.id ?? defaultEngine,
        voice_ref_a: routeZeroShot(engineA) ? voiceRefA.voiceRefId || null : null,
        voice_ref_b: routeZeroShot(engineB) ? voiceRefB.voiceRefId || null : null,
        reference_audio_a: routeZeroShot(engineA) ? voiceRefA.referenceAudioPath || null : null,
        reference_audio_b: routeZeroShot(engineB) ? voiceRefB.referenceAudioPath || null : null,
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
    // 404 是终态（任务已不在内存），不重试；其余错误最多 2 次
    retry: (failureCount, error) => !isDuetTaskGone(error) && failureCount < 2,
    refetchInterval: (query) =>
      duetPollInterval({
        status: (query.state.data as DuetTask | undefined)?.status,
        hasData: Boolean(query.state.data),
        error: query.state.error,
        failureCount: query.state.fetchFailureCount,
      }),
  })

  const submitDisabled =
    !audio ||
    !separationReady ||
    enginesQuery.isPending ||
    engineNotReady ||
    zeroShotMissing ||
    createMutation.isPending
  const showSeparationGuidance =
    (capability.isSuccess && !separationReady) || isServiceUnavailable(createMutation.error)
  const engineHint = engineNotReady
    ? t('svc.notReadySubmit')
    : zeroShotMissing
      ? t('svc.zeroShotNeedsVoice')
      : undefined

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

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2">
                <EngineSelect
                  id="duet-engine-a"
                  label={t('duet.engineA')}
                  value={engineA?.id ?? defaultEngine}
                  onChange={setEngineAId}
                />
                <RouteSourceSelect
                  idPrefix="duet-a"
                  engine={engineA}
                  models={models}
                  modelValue={modelA}
                  onModelChange={setModelA}
                  voiceRef={voiceRefA}
                  onVoiceRefChange={setVoiceRefA}
                  modelEmptyLabel={t('duet.modelOptional')}
                />
              </div>
              <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2">
                <EngineSelect
                  id="duet-engine-b"
                  label={t('duet.engineB')}
                  value={engineB?.id ?? defaultEngine}
                  onChange={setEngineBId}
                />
                <RouteSourceSelect
                  idPrefix="duet-b"
                  engine={engineB}
                  models={models}
                  modelValue={modelB}
                  onModelChange={setModelB}
                  voiceRef={voiceRefB}
                  onVoiceRefChange={setVoiceRefB}
                  modelEmptyLabel={t('duet.modelOptional')}
                />
              </div>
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
                      : engineHint
                }
              >
                {createMutation.isPending ? t('duet.submitting') : t('duet.submit')}
              </Button>
              {!audio ? (
                <span className="text-[10px] text-warning">{t('duet.audioNeeded')}</span>
              ) : null}
              {engineHint ? <span className="text-[10px] text-warning">{engineHint}</span> : null}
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

interface RouteSourceSelectProps {
  idPrefix: string
  engine: SvcEngine | undefined
  models: SvcModel[]
  modelValue: string
  onModelChange: (value: string) => void
  voiceRef: VoiceRefChoiceState
  onVoiceRefChange: (value: VoiceRefChoiceState) => void
  modelEmptyLabel: string
}

function RouteSourceSelect({
  idPrefix,
  engine,
  models,
  modelValue,
  onModelChange,
  voiceRef,
  onVoiceRefChange,
  modelEmptyLabel,
}: RouteSourceSelectProps) {
  const { t } = useI18n()

  if (isZeroShot(engine)) {
    return (
      <VoiceRefSelect
        id={`${idPrefix}-voice-ref`}
        label={t('duet.voiceRef')}
        value={voiceRef}
        onChange={onVoiceRefChange}
      />
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${idPrefix}-model`} className="text-xs font-medium text-muted">
        {t('duet.model')}
      </label>
      <select
        id={`${idPrefix}-model`}
        value={modelValue}
        onChange={(event) => onModelChange(event.target.value)}
        className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg"
      >
        <option value="">{modelEmptyLabel}</option>
        {models.map((model) => (
          <option key={model.path} value={model.path}>
            {model.name}
          </option>
        ))}
      </select>
    </div>
  )
}
