/**
 * 任务中心：SSE 主 + 轮询兜底；展示 stage / progress / steps / error，完成播放。
 *
 * 展示组件（TaskCenter）纯受控；TaskCenterPanel 订阅 taskStore 并驱动监听，
 * 挂载时补拉一次后端任务列表（`GET /api/music/tasks`），使刷新后仍能看到历史任务。
 */
import { useEffect } from 'react'
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  Loader2,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
  Zap,
} from 'lucide-react'
import { apiUrl } from '@/api/http'
import { musicApi } from '@/api/music'
import type { TaskInfo, TaskStatus, TaskStepStatus } from '@/api/types'
import { Button, Empty } from '@/components/ui'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'
import { cn } from '@/lib/cn'
import { useTaskStore } from '@/stores/taskStore'
import type { SseState } from '@/stores/taskStore'

const STATUS_TONE: Record<TaskStatus, string> = {
  pending: 'bg-surface-3 text-muted',
  running: 'bg-accent/15 text-accent',
  completed: 'bg-success/15 text-success',
  failed: 'bg-danger/15 text-danger',
}

const STEP_LABEL: Record<string, TranslationKey> = {
  validate: 'compose.step.validate',
  accompaniment: 'compose.step.accompaniment',
  vocal: 'compose.step.vocal',
  svc: 'compose.step.svc',
  mix: 'compose.step.mix',
}

const SSE_LABEL: Record<SseState, TranslationKey> = {
  idle: 'compose.sseIdle',
  connecting: 'compose.sseConnecting',
  open: 'compose.sseOpen',
  fallback: 'compose.sseFallback',
}

export interface TaskCenterProps {
  tasks: TaskInfo[]
  watched: string[]
  sseState: SseState
  onWatch: (songId: string) => void
  onUnwatch: (songId: string) => void
  onClearFinished: () => void
}

export function TaskCenter({
  tasks,
  watched,
  sseState,
  onWatch,
  onUnwatch,
  onClearFinished,
}: TaskCenterProps) {
  const { t } = useI18n()

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]',
            sseState === 'open'
              ? 'border-success/40 bg-success/10 text-success'
              : 'border-border bg-surface-2 text-muted',
          )}
          data-testid="task-sse-state"
        >
          {sseState === 'open' ? (
            <Wifi className="h-3 w-3" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3 w-3" aria-hidden="true" />
          )}
          {t(SSE_LABEL[sseState])}
        </span>
        {tasks.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            iconLeft={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={onClearFinished}
          >
            {t('task.clearFinished')}
          </Button>
        ) : null}
      </div>

      {tasks.length === 0 ? (
        <Empty title={t('task.empty')} description={t('task.emptyDesc')} />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {tasks.map((task) => (
            <TaskCard
              key={task.song_id}
              task={task}
              watched={watched.includes(task.song_id)}
              onWatch={() => onWatch(task.song_id)}
              onUnwatch={() => onUnwatch(task.song_id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function TaskCard({
  task,
  watched,
  onWatch,
  onUnwatch,
}: {
  task: TaskInfo
  watched: boolean
  onWatch: () => void
  onUnwatch: () => void
}) {
  const { t } = useI18n()
  const progress = Math.round((task.progress ?? 0) * 100)
  const steps = task.steps ?? []
  return (
    <article className="rounded-md border border-border bg-surface-2/40 p-2.5" data-testid={`task-${task.song_id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-xs font-medium text-fg">{task.title}</h3>
          <p className="truncate font-mono text-[10px] text-muted">{task.song_id}</p>
        </div>
        <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10px]', STATUS_TONE[task.status])}>
          {t(`task.status.${task.status}` as const)}
        </span>
      </div>

      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3"
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={t('compose.taskProgress', { progress })}
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            task.status === 'failed' ? 'bg-danger' : task.status === 'completed' ? 'bg-success' : 'bg-accent',
          )}
          style={{ width: `${progress}%` }}
        />
      </div>
      <div className="mt-1 flex items-center justify-between text-[10px] text-muted">
        <span>
          {t('task.stage')}: {task.stage ?? '—'} · {progress}%
        </span>
        <span className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5"
            iconLeft={<RefreshCw className="h-3 w-3" aria-hidden="true" />}
            onClick={onWatch}
            aria-label={t('task.refresh')}
          />
          {watched ? (
            <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" onClick={onUnwatch}>
              {t('task.unwatch')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5"
              iconLeft={<Zap className="h-3 w-3" aria-hidden="true" />}
              onClick={onWatch}
              aria-label={t('task.watch')}
            />
          )}
          {task.audio_url ? (
            <a
              href={apiUrl(task.audio_url)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] text-accent hover:bg-surface-3"
            >
              {t('task.audio')}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}
        </span>
      </div>

      {task.error ? (
        <p className="mt-1.5 break-words rounded bg-danger/10 px-1.5 py-1 text-[10px] text-danger" role="alert">
          {task.error}
        </p>
      ) : null}

      {steps.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1" aria-label={t('compose.taskSteps')}>
          {steps.map((step) => (
            <li key={step.name} className="flex items-center justify-between gap-2 text-[10px] text-muted">
              <span className="flex min-w-0 items-center gap-1">
                <StepIcon status={step.status} />
                <span className="truncate">
                  {STEP_LABEL[step.name] ? t(STEP_LABEL[step.name]) : step.name}
                </span>
              </span>
              <span className={cn('shrink-0', step.status === 'failed' && 'text-danger')}>
                {t(`task.status.${step.status === 'skipped' ? 'skipped' : step.status}` as const)}
              </span>
              {step.error ? <span className="sr-only">{step.error}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}

      {task.status === 'completed' && task.audio_url ? (
        <div className="mt-2 flex flex-col gap-1">
          <span className="text-[10px] text-muted">{t('compose.taskPlayback')}</span>
          <audio
            controls
            preload="none"
            src={apiUrl(task.audio_url)}
            aria-label={t('compose.taskPlayback')}
            className="h-8 w-full"
            data-testid={`task-audio-${task.song_id}`}
          />
        </div>
      ) : null}
    </article>
  )
}

function StepIcon({ status }: { status: TaskStepStatus }) {
  if (status === 'completed') return <CheckCircle2 className="h-3 w-3 text-success" aria-hidden="true" />
  if (status === 'failed') return <XCircle className="h-3 w-3 text-danger" aria-hidden="true" />
  if (status === 'running') return <Loader2 className="h-3 w-3 animate-spin text-accent" aria-hidden="true" />
  return <Circle className="h-3 w-3 text-muted" aria-hidden="true" />
}

export function TaskCenterPanel() {
  const tasks = useTaskStore((state) => state.tasks)
  const watched = useTaskStore((state) => state.watched)
  const sseState = useTaskStore((state) => state.sseState)
  const watchTask = useTaskStore((state) => state.watchTask)
  const unwatchTask = useTaskStore((state) => state.unwatchTask)
  const clearFinished = useTaskStore((state) => state.clearFinished)
  const upsertTask = useTaskStore((state) => state.upsertTask)

  // 挂载时补拉历史任务（刷新后 store 归零 → 仅靠 SSE/轮询看不到已完成任务）。
  // 合并规则：本地已存在且非终态的任务**整条跳过**，保留 SSE/轮询的实时进度；
  // 拉取失败静默（旧后端无该端点 / Mock 未覆盖时不得影响主链路）。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const history = await musicApi.listTasks()
        if (cancelled) return
        const current = useTaskStore.getState().tasks
        history.tasks.forEach((task) => {
          const existing = current[task.song_id]
          const localActive =
            existing && (existing.status === 'pending' || existing.status === 'running')
          if (localActive) return
          upsertTask(task)
        })
      } catch {
        // 历史补拉为旁路增强，失败不影响 SSE + 轮询
      }
    })()
    return () => {
      cancelled = true
    }
  }, [upsertTask])

  const list = (Object.values(tasks) as TaskInfo[]).sort((left, right) => {
    const a = left.created_at ?? ''
    const b = right.created_at ?? ''
    return a < b ? 1 : -1
  })

  return (
    <TaskCenter
      tasks={list}
      watched={watched}
      sseState={sseState}
      onWatch={watchTask}
      onUnwatch={unwatchTask}
      onClearFinished={clearFinished}
    />
  )
}
