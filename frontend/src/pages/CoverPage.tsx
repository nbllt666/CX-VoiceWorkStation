import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AudioWaveform, CheckCircle2, Sparkles, TriangleAlert } from 'lucide-react'
import { coverApi, isAcceptedAnalyze } from '@/api/cover'
import type { CoverAnalyzeStage, CoverAnalyzeTask } from '@/api/cover'
import { svcApi } from '@/api/svc'
import {
  useCoverStatusQuery,
  useModelProfilesQuery,
  useSvcEnginesQuery,
  useSvcModelsQuery,
} from '@/api/queries'
import type {
  AudioUploadResult,
  CoverAnalysisResult,
  ModelProfile,
  VoiceProfile,
} from '@/api/types'
import { Button, Empty, Input, Loading, Panel } from '@/components/ui'
import { AudioUploader } from '@/components/audio/AudioUploader'
import { WaveformPlayer } from '@/components/audio/WaveformPlayer'
import { EngineSelect, isZeroShot } from '@/components/svc/EngineSelect'
import { VoiceRefSelect } from '@/components/svc/VoiceRefSelect'
import type { VoiceRefChoice } from '@/components/svc/VoiceRefSelect'
import { describeApiError } from '@/components/common/describeApiError'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { cn } from '@/lib/cn'
import { PageShell } from './PageShell'

/** 分析交互状态机：idle → submitting → running → success | failed | cancelled。 */
type AnalyzePhase = 'idle' | 'submitting' | 'running' | 'success' | 'failed' | 'cancelled'

/** 轮询间隔与退避（真实边界进度由后端上报，前端只决定多久问一次）。 */
const POLL_INTERVAL_MS = 1_000
const POLL_MAX_BACKOFF_MS = 8_000
const POLL_MAX_FAILURES = 5

/** 阶段文案键（与后端 stage 枚举一一对应）。 */
const STAGE_LABEL_KEYS: Record<CoverAnalyzeStage, TranslationKey> = {
  validating: 'cover.stage.validating',
  separating: 'cover.stage.separating',
  analyzing: 'cover.stage.analyzing',
  advising: 'cover.stage.advising',
  done: 'cover.stage.done',
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function profileName(profile: ModelProfile): string {
  if (profile.model_name) return profile.model_name
  if (profile.speaker) return profile.speaker
  const speakerName = profile.speaker_name
  return typeof speakerName === 'string' && speakerName ? speakerName : '—'
}

function MetricGrid({ profile }: { profile: VoiceProfile }) {
  const { t } = useI18n()
  const items = [
    { label: t('cover.medianHz'), value: profile.f0_median_hz?.toFixed?.(1) ?? '—' },
    { label: t('cover.midiMedian'), value: profile.f0_median_midi?.toFixed?.(1) ?? '—' },
    { label: t('cover.rangeLow'), value: profile.range_low_midi?.toFixed?.(1) ?? '—' },
    { label: t('cover.rangeHigh'), value: profile.range_high_midi?.toFixed?.(1) ?? '—' },
    { label: t('cover.range'), value: profile.range_span_semitones?.toFixed?.(1) ?? '—' },
    { label: t('cover.voiced'), value: profile.voiced_ratio?.toFixed?.(2) ?? '—' },
  ]
  return (
    <dl className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
      {items.map((item) => (
        <div key={item.label} className="rounded border border-border bg-surface-2/50 px-2 py-1">
          <dt className="text-[10px] text-muted">{item.label}</dt>
          <dd className="font-mono text-[11px] text-fg">{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * 翻唱页（T8 + Task 6）：受控上传 → 音域分析（目标画像/推荐转调/音域警告/画像不可得）
 * → 引擎选择（trained 用模型 + speaker；zero_shot 用音色卡/临时参考音频）→ 推理播放。
 */
export function CoverPage() {
  const { t } = useI18n()
  const [audio, setAudio] = useState<AudioUploadResult | null>(null)
  const [analysisModel, setAnalysisModel] = useState('')
  const [inferModel, setInferModel] = useState('')
  const [engineId, setEngineId] = useState('')
  const [speakerId, setSpeakerId] = useState(0)
  const [transpose, setTranspose] = useState(0)
  const [voiceRef, setVoiceRef] = useState<VoiceRefChoice>({
    voiceRefId: '',
    referenceAudioPath: '',
  })

  const coverStatus = useCoverStatusQuery()
  const modelsQuery = useSvcModelsQuery()
  const profilesQuery = useModelProfilesQuery()
  const enginesQuery = useSvcEnginesQuery()

  const models = modelsQuery.data?.models ?? []
  const profiles = profilesQuery.data?.profiles ?? []
  const engines = enginesQuery.data?.engines ?? []
  const effectiveEngineId = engineId || enginesQuery.data?.default_engine || 'sovits_svc'
  const selectedEngine = engines.find((engine) => engine.id === effectiveEngineId)
  const zeroShot = isZeroShot(selectedEngine)
  const trained = !zeroShot
  const selectedInferModel = models.find((model) => model.name === inferModel)

  // --- 音域分析：异步任务态（提交 → 轮询 → 终态），同步结果作为回退 ---------------
  const [analysis, setAnalysis] = useState<CoverAnalysisResult | null>(null)
  const [analyzePhase, setAnalyzePhase] = useState<AnalyzePhase>('idle')
  const [analyzeTask, setAnalyzeTask] = useState<CoverAnalyzeTask | null>(null)
  const [analyzeError, setAnalyzeError] = useState<unknown>(null)
  // runToken 递增即作废在途轮询（重新提交 / 取消 / 换音频时都不得被旧响应改写）
  const runTokenRef = useRef(0)

  function resetAnalysis() {
    runTokenRef.current += 1
    setAnalysis(null)
    setAnalyzeTask(null)
    setAnalyzeError(null)
    setAnalyzePhase('idle')
  }

  function applyAnalysis(result: CoverAnalysisResult) {
    setAnalysis(result)
    setAnalyzePhase('success')
    if (typeof result.recommended_transpose === 'number') {
      setTranspose(result.recommended_transpose)
    }
  }

  async function pollAnalyzeTask(taskId: string, token: number) {
    let delay = POLL_INTERVAL_MS
    let failures = 0
    // 先立即问一次（提交后任务通常已在 queued/running），失败按指数退避重试
    while (runTokenRef.current === token) {
      try {
        const task = await coverApi.analyzeTask(taskId)
        if (runTokenRef.current !== token) return
        failures = 0
        delay = POLL_INTERVAL_MS
        setAnalyzeTask(task)
        if (task.status === 'success' && task.result) {
          applyAnalysis(task.result)
          return
        }
        if (task.status === 'failed') {
          setAnalyzePhase('failed')
          setAnalyzeError(new Error(task.error || t('cover.analysisFailed')))
          return
        }
        if (task.status === 'cancelled') {
          setAnalyzePhase('cancelled')
          return
        }
      } catch (error) {
        if (runTokenRef.current !== token) return
        failures += 1
        if (failures >= POLL_MAX_FAILURES) {
          setAnalyzePhase('failed')
          setAnalyzeError(error)
          return
        }
        delay = Math.min(delay * 2, POLL_MAX_BACKOFF_MS)
      }
      await sleep(delay)
    }
  }

  async function startAnalysis() {
    if (!audio) return
    const token = runTokenRef.current + 1
    runTokenRef.current = token
    setAnalysis(null)
    setAnalyzeTask(null)
    setAnalyzeError(null)
    setAnalyzePhase('submitting')
    try {
      const started = await coverApi.analyzeStart({
        audio_path: audio.audio_path,
        model_name: analysisModel || null,
      })
      if (runTokenRef.current !== token) return
      if (!isAcceptedAnalyze(started)) {
        // 回退：后端未支持 ?async=1（或 Mock 忽略 query）→ 直接按同步结果渲染
        applyAnalysis(started)
        return
      }
      setAnalyzePhase('running')
      await pollAnalyzeTask(started.task_id, token)
    } catch (error) {
      if (runTokenRef.current !== token) return
      setAnalyzePhase('failed')
      setAnalyzeError(error)
    }
  }

  async function cancelAnalysis() {
    const taskId = analyzeTask?.task_id
    runTokenRef.current += 1 // 先停轮询，避免取消应答与轮询应答互相覆盖
    if (!taskId) {
      setAnalyzePhase('cancelled')
      return
    }
    try {
      const task = await coverApi.cancelAnalyze(taskId)
      setAnalyzeTask(task)
      setAnalyzePhase('cancelled')
    } catch (error) {
      setAnalyzePhase('failed')
      setAnalyzeError(error)
    }
  }

  const analyzeBusy = analyzePhase === 'submitting' || analyzePhase === 'running'
  // 进度只显示后端上报的真实边界值；未知任务（同步回退）不显示进度条
  const analyzeProgress = analyzeTask?.progress ?? 0
  const analyzeStage = analyzeTask?.stage ?? 'validating'

  const inferMutation = useMutation({
    mutationFn: () => {
      if (!audio) throw new Error(t('cover.needAudio'))
      return svcApi.infer({
        engine: effectiveEngineId,
        audio_path: audio.audio_path,
        model_path: trained ? selectedInferModel?.path ?? null : null,
        speaker_id: trained ? speakerId : 0,
        transpose,
        voice_ref_id: zeroShot && voiceRef.voiceRefId ? voiceRef.voiceRefId : null,
        reference_audio_path:
          zeroShot && !voiceRef.voiceRefId && voiceRef.referenceAudioPath
            ? voiceRef.referenceAudioPath
            : null,
        engine_params: {},
      })
    },
  })

  const inferResult = inferMutation.data
  const separationReady = coverStatus.data?.separation_ready

  const engineNotReady = Boolean(selectedEngine && !selectedEngine.ready)
  const missingZeroShotVoice = zeroShot && !voiceRef.voiceRefId && !voiceRef.referenceAudioPath
  const missingModel = trained && !selectedInferModel
  const submitDisabled =
    !audio || enginesQuery.isPending || engineNotReady || missingZeroShotVoice || missingModel
  const submitHint = !audio
    ? t('cover.needAudio')
    : engineNotReady
      ? t('svc.notReadySubmit')
      : missingZeroShotVoice
        ? t('svc.zeroShotNeedsVoice')
        : missingModel
          ? t('cover.selectModelFirst')
          : undefined

  return (
    <PageShell title={t('cover.title')} description={t('cover.subtitle')}>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel
          title={t('cover.source')}
          subtitle={t('cover.subtitle')}
          actions={
            <span
              className={cn(
                'flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]',
                separationReady
                  ? 'border-success/40 bg-success/10 text-success'
                  : 'border-warning/40 bg-warning/10 text-warning',
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  separationReady ? 'bg-success' : 'bg-warning',
                )}
                aria-hidden="true"
              />
              {separationReady ? t('cover.separationReady') : t('cover.separationNotReady')}
            </span>
          }
        >
          <div className="flex flex-col gap-3">
            <AudioUploader
              onUploaded={(result) => {
                setAudio(result)
                resetAnalysis()
                inferMutation.reset()
              }}
            />

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="cover-target-model" className="text-xs font-medium text-muted">
                  {t('cover.targetModel')}
                </label>
                <select
                  id="cover-target-model"
                  value={analysisModel}
                  onChange={(event) => setAnalysisModel(event.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg"
                >
                  <option value="">{t('cover.keepEmpty')}</option>
                  {models.map((model) => (
                    <option key={model.path} value={model.name}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <Button
                  size="md"
                  variant="primary"
                  loading={analyzeBusy}
                  disabled={!audio || analyzeBusy}
                  iconLeft={<AudioWaveform className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => void startAnalysis()}
                  title={!audio ? t('cover.needAudio') : undefined}
                >
                  {analyzeBusy ? t('cover.analyzing') : t('cover.analyze')}
                </Button>
              </div>
            </div>

            {analyzePhase === 'running' && analyzeTask ? (
              <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-2/40 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-fg" data-testid="cover-analyze-stage">
                    {t('cover.analyzeStage')}: {t(STAGE_LABEL_KEYS[analyzeStage])}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-muted">{analyzeProgress}%</span>
                    <Button size="sm" variant="ghost" onClick={() => void cancelAnalysis()}>
                      {t('cover.cancelAnalyze')}
                    </Button>
                  </div>
                </div>
                <div
                  role="progressbar"
                  aria-label={t('cover.analyzeProgress')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={analyzeProgress}
                  className="h-1.5 w-full overflow-hidden rounded bg-border"
                >
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${analyzeProgress}%` }}
                  />
                </div>
              </div>
            ) : null}

            {analyzePhase === 'cancelled' ? (
              <p
                role="status"
                data-testid="cover-analyze-cancelled"
                className="break-words rounded-md border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted"
              >
                {t('cover.analysisCancelled')}
              </p>
            ) : null}

            {analyzePhase === 'failed' ? (
              <p
                role="alert"
                className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
              >
                {t('cover.analysisFailed')}:{' '}
                {describeApiError(analyzeError, t('common.error'))}
              </p>
            ) : null}

            {analysis ? (
              <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/40 p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-fg">{t('cover.analysis')}</span>
                  {analysis.separation_used ? (
                    <span className="flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[10px] text-success">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      {t('cover.separationUsed')}
                    </span>
                  ) : null}
                </div>

                <div>
                  <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    {t('cover.sourceProfile')}
                  </h3>
                  <MetricGrid profile={analysis.profile} />
                </div>

                {typeof analysis.recommended_transpose === 'number' ? (
                  <div className="flex flex-wrap items-center gap-2 rounded border border-accent/40 bg-accent/10 px-2.5 py-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                    <span className="text-[11px] text-fg">
                      {t('cover.recommended', { value: analysis.recommended_transpose })}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setTranspose(analysis.recommended_transpose as number)}
                    >
                      {t('cover.useRecommended', { value: analysis.recommended_transpose })}
                    </Button>
                  </div>
                ) : null}

                {analysis.range_warning ? (
                  <p className="flex items-start gap-1.5 break-words rounded border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      <span className="font-medium">{t('cover.rangeWarning')}: </span>
                      {analysis.range_warning}
                    </span>
                  </p>
                ) : null}

                {analysis.profile_unavailable ? (
                  <p className="break-words rounded border border-border bg-surface px-2.5 py-1.5 text-[11px] text-muted">
                    {analysis.profile_unavailable}
                  </p>
                ) : null}

                {analysis.model_name ? (
                  <p className="text-[10px] text-muted">
                    {t('cover.targetModel')}: <span className="font-mono">{analysis.model_name}</span>
                  </p>
                ) : null}

                {!analysis.recommended_transpose && !analysis.profile_unavailable ? (
                  <p className="text-[10px] text-muted">{t('cover.profileUnavailableShort')}</p>
                ) : null}
              </div>
            ) : analyzePhase === 'idle' ? (
              <p className="text-[10px] leading-4 text-muted">{t('cover.pipelineHint')}</p>
            ) : null}
          </div>
        </Panel>

        <Panel title={t('cover.modelProfiles')}>
          {profilesQuery.isPending ? (
            <Loading label={t('common.loading')} />
          ) : profilesQuery.isError ? (
            <Empty
              title={t('common.error')}
              description={t('cover.profileUnavailable')}
              action={
                <Button size="sm" onClick={() => void profilesQuery.refetch()}>
                  {t('common.retry')}
                </Button>
              }
            />
          ) : profiles.length === 0 ? (
            <Empty
              icon={<AudioWaveform className="h-8 w-8" aria-hidden="true" />}
              title={t('cover.profileEmpty')}
              description={t('cover.profileUnavailable')}
            />
          ) : (
            <ul className="flex flex-col gap-1.5" aria-label={t('cover.modelProfiles')}>
              {profiles.map((profile, index) => {
                const name = profileName(profile)
                const computedAt = profile.computed_at
                return (
                  <li
                    key={`${name}-${computedAt ?? index}`}
                    className="rounded-md border border-border bg-surface-2/50 p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-fg">{name}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={name === '—'}
                        onClick={() => setAnalysisModel(name)}
                      >
                        {t('cover.selectProfile')}
                      </Button>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-2 text-[10px] text-muted">
                      <span>
                        {t('cover.midiMedian')}{' '}
                        <span className="font-mono text-fg">
                          {profile.f0_median_midi?.toFixed?.(1) ?? '—'}
                        </span>
                      </span>
                      <span>
                        {t('cover.range')}{' '}
                        <span className="font-mono text-fg">
                          {profile.range_span_semitones?.toFixed?.(1) ?? '—'}
                        </span>
                      </span>
                      <span>
                        {t('cover.voiced')}{' '}
                        <span className="font-mono text-fg">
                          {profile.voiced_ratio?.toFixed?.(2) ?? '—'}
                        </span>
                      </span>
                      {computedAt ? (
                        <span>
                          {t('cover.profileComputedAt')}{' '}
                          <span className="font-mono text-fg">{computedAt}</span>
                        </span>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Panel>
      </div>

      <Panel
        title={t('cover.infer')}
        subtitle={selectedInferModel ? selectedInferModel.path : t('cover.selectModelFirst')}
      >
        <div className="flex flex-col gap-3">
          <EngineSelect value={effectiveEngineId} onChange={setEngineId} />

          <div className="grid gap-2 sm:grid-cols-2">
            {trained ? (
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="cover-svc-model" className="text-xs font-medium text-muted">
                  {t('cover.svcModel')}
                </label>
                <select
                  id="cover-svc-model"
                  value={inferModel}
                  onChange={(event) => setInferModel(event.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg"
                >
                  <option value="">{t('cover.selectModelFirst')}</option>
                  {models.map((model) => (
                    <option key={model.path} value={model.name}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <VoiceRefSelect value={voiceRef} onChange={setVoiceRef} />
            )}
            <Input
              label={t('cover.transpose')}
              type="number"
              min={-24}
              max={24}
              value={transpose}
              onChange={(event) => setTranspose(Number(event.target.value) || 0)}
            />
          </div>

          {trained ? (
            <Input
              label={t('cover.speaker')}
              type="number"
              min={0}
              value={speakerId}
              onChange={(event) => setSpeakerId(Number(event.target.value) || 0)}
            />
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              loading={inferMutation.isPending}
              disabled={submitDisabled}
              iconLeft={<Sparkles className="h-4 w-4" aria-hidden="true" />}
              onClick={() => inferMutation.mutate()}
              title={submitHint}
            >
              {inferMutation.isPending ? t('cover.inferring') : t('cover.infer')}
            </Button>
            {selectedEngine ? (
              <span className="text-[10px] text-muted">
                {t('svc.engine')}: <span className="font-mono">{selectedEngine.name}</span>
              </span>
            ) : null}
            {selectedInferModel ? (
              <span className="break-all font-mono text-[10px] text-muted">
                {t('cover.modelPath')}: {selectedInferModel.path}
              </span>
            ) : null}
          </div>

          {submitHint ? <p className="text-[10px] text-warning">{submitHint}</p> : null}

          {inferMutation.isError ? (
            <p
              role="alert"
              className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
            >
              {t('cover.inferFailed')}:{' '}
              {describeApiError(inferMutation.error, t('common.error'))}
            </p>
          ) : null}

          {inferResult ? (
            <div className="rounded-md border border-border bg-surface-2/40 p-2.5">
              <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                {t('cover.result')}
              </h3>
              <WaveformPlayer
                src={inferResult.audio_url}
                downloadName={inferResult.output_filename}
                label={t('cover.result')}
              />
              <p className="mt-1 break-all font-mono text-[10px] text-muted">
                {inferResult.audio_url}
              </p>
            </div>
          ) : null}
        </div>
      </Panel>
    </PageShell>
  )
}
