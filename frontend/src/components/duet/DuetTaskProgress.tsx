import { Users } from 'lucide-react'
import type { DuetTask, TaskStepStatus, VoiceProfile } from '@/api/types'
import { Button, Empty, Loading, Panel } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { cn } from '@/lib/cn'
import { WaveformPlayer } from '@/components/audio/WaveformPlayer'

export interface DuetTaskProgressProps {
  taskId?: string | null
  task?: DuetTask
  isPending?: boolean
  error?: string | null
  onRetry?: () => void
}

const STATUS_TONE: Record<DuetTask['status'], string> = {
  pending: 'bg-surface-3 text-muted',
  running: 'bg-accent/15 text-accent',
  completed: 'bg-success/15 text-success',
  failed: 'bg-danger/15 text-danger',
}

const STAGE_LABEL: Record<DuetTask['stage'], TranslationKey> = {
  pending: 'duet.stage.pending',
  separate: 'duet.stage.separate',
  split: 'duet.stage.split',
  analyze: 'duet.stage.analyze',
  svc_a: 'duet.stage.svc_a',
  svc_b: 'duet.stage.svc_b',
  mix: 'duet.stage.mix',
  done: 'duet.stage.done',
}

type TransposeSource = 'auto' | 'explicit' | 'fallback'
type DuetStageName = Exclude<DuetTask['stage'], 'pending' | 'done'>

const TRANSPOSE_SOURCE: Record<TransposeSource, TranslationKey> = {
  auto: 'duet.source.auto',
  explicit: 'duet.source.explicit',
  fallback: 'duet.source.fallback',
}

const STEP_TONE: Record<TaskStepStatus, string> = {
  pending: 'border-border bg-surface-2 text-muted',
  running: 'border-accent/50 bg-accent/10 text-accent',
  completed: 'border-success/40 bg-success/10 text-success',
  failed: 'border-danger/40 bg-danger/10 text-danger',
  skipped: 'border-border bg-surface-3 text-muted',
}

const STEP_LABEL: Record<TaskStepStatus, TranslationKey> = {
  pending: 'task.status.pending',
  running: 'task.status.running',
  completed: 'task.status.completed',
  failed: 'task.status.failed',
  skipped: 'duet.step.skipped',
}

const DUET_STAGE_NAMES: readonly DuetStageName[] = [
  'separate',
  'split',
  'analyze',
  'svc_a',
  'svc_b',
  'mix',
]

/**
 * 合唱任务进度（T8）：状态/阶段/进度/stages 明细/实际 transpose/备注/成品播放。
 * 数据由 DuetPage 的轮询查询注入，本组件保持纯展示，便于单测。
 */
export function DuetTaskProgress({
  taskId,
  task,
  isPending = false,
  error,
  onRetry,
}: DuetTaskProgressProps) {
  const { t, language } = useI18n()

  if (!taskId) {
    return (
      <Empty
        icon={<Users className="h-7 w-7" aria-hidden="true" />}
        title={t('duet.empty')}
        description={t('duet.emptyDesc')}
      />
    )
  }

  if (isPending) {
    return <Loading label={t('duet.polling')} />
  }

  if (error) {
    return (
      <Empty
        title={t('common.error')}
        description={error}
        action={
          onRetry ? (
            <Button size="sm" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          ) : undefined
        }
      />
    )
  }

  if (!task) {
    return <Empty title={t('duet.taskMissing')} />
  }

  const progress = Math.round((task.progress ?? 0) * 100)
  const finishedName = task.audio_url ? task.audio_url.split('/').pop() ?? undefined : undefined
  const analysis = task.analysis as { a?: VoiceProfile; b?: VoiceProfile }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-medium',
            STATUS_TONE[task.status],
          )}
        >
          {t(`task.status.${task.status}` as const)}
        </span>
        <span className="font-mono text-[10px] text-muted">{task.task_id}</span>
        <span className="ml-auto text-[10px] text-muted">
          {t('duet.stage')}: {t(STAGE_LABEL[task.stage] ?? 'duet.stage.pending')}
        </span>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
          <span>{t('duet.progress')}</span>
          <span className="font-mono">{progress}%</span>
        </div>
        <div
          className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3"
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={cn(
              'h-full rounded-full transition-[width]',
              task.status === 'failed' ? 'bg-danger' : 'bg-accent',
            )}
            style={{ width: `${progress}%` }}
          />
        </div>
      </div>

      {task.status === 'running' || task.status === 'pending' ? (
        <p className="text-[10px] text-muted">{t('duet.polling')}</p>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-2">
        {(['a', 'b'] as const).map((part) => {
          const value = task.transposes?.[part] ?? 0
          const source: TransposeSource = task.transposes?.[`source_${part}`] ?? 'fallback'
          return (
            <div
              key={part}
              className="rounded-md border border-border bg-surface-2/50 px-2.5 py-1.5"
            >
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span>
                  {t('duet.actualTranspose')} {part.toUpperCase()}
                </span>
                <span className="rounded bg-surface-3 px-1 py-0.5">{t(TRANSPOSE_SOURCE[source])}</span>
              </div>
              <p className="mt-0.5 font-mono text-sm text-fg">
                {value > 0 ? `+${value}` : value} {t('duet.semitones')}
              </p>
            </div>
          )
        })}
      </div>

      {task.transposes?.notes?.length ? (
        <div>
          <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t('duet.notes')}
          </h3>
          <ul className="mt-1 flex flex-col gap-1">
            {task.transposes.notes.map((note) => (
              <li key={note} className="break-words text-[10px] leading-4 text-muted">
                • {note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted">
          {t('duet.stages')}
        </h3>
        <ul className="mt-1 flex flex-wrap gap-1.5">
          {DUET_STAGE_NAMES.map((name) => {
            const status = task.stages?.[name] ?? 'pending'
            return (
              <li
                key={name}
                className={cn('rounded border px-1.5 py-0.5 text-[10px]', STEP_TONE[status])}
              >
                {t(STAGE_LABEL[name])}: {t(STEP_LABEL[status])}
              </li>
            )
          })}
        </ul>
      </div>

      {analysis.a || analysis.b ? (
        <div>
          <h3 className="text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t('duet.analysis')}
          </h3>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {(['a', 'b'] as const).map((part) => {
              const profile = analysis[part]
              if (!profile) return null
              return (
                <p key={part} className="rounded border border-border px-2 py-1 text-[10px] text-muted">
                  {part.toUpperCase()}: {t('cover.midiMedian')}{' '}
                  <span className="font-mono text-fg">{profile.f0_median_midi.toFixed(1)}</span>
                  {' · '}
                  {t('cover.range')}{' '}
                  <span className="font-mono text-fg">{profile.range_span_semitones.toFixed(1)}</span>
                </p>
              )
            })}
          </div>
        </div>
      ) : null}

      {task.notes?.length ? (
        <ul className="flex flex-col gap-1">
          {task.notes.map((note) => (
            <li key={note} className="break-words text-[10px] leading-4 text-muted">
              • {note}
            </li>
          ))}
        </ul>
      ) : null}

      {task.error ? (
        <p
          role="alert"
          className="break-words rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
        >
          {t('duet.taskFailed')}: {task.error}
        </p>
      ) : null}

      {task.audio_url ? (
        <div className="rounded-md border border-border bg-surface-2/40 p-2.5">
          <h3 className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
            {t('duet.finalAudio')}
          </h3>
          <WaveformPlayer
            src={task.audio_url}
            downloadName={finishedName}
            label={t('duet.finalAudio')}
          />
          {task.finished_at ? (
            <p className="mt-1 text-[10px] text-muted">
              {new Date(task.finished_at).toLocaleString(language)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** 供页面复用的任务面板包装（标题固定）。 */
export function DuetTaskPanel(props: DuetTaskProgressProps) {
  const { t } = useI18n()
  return (
    <Panel title={t('duet.taskProgress')} contentClassName="min-h-[180px]">
      <DuetTaskProgress {...props} />
    </Panel>
  )
}
