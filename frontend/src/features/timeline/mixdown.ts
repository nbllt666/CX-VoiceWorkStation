/**
 * 混音任务轮询状态机（纯异步函数，依赖可注入，便于单测）。
 *
 * 后端 `POST /mixdown` 返回 202 {status, task_id}；
 * `GET /mixdown/{task_id}` 返回 status=pending|running|completed|failed。
 * 任务态仅存于服务进程内存，服务重启后 GET 为 404。
 */
import type { MixdownTask } from './types'
import type { TimelineApi } from './api'

export const DEFAULT_POLL_INTERVAL_MS = 1200
export const DEFAULT_MAX_ATTEMPTS = 300

export interface MixdownPollOptions {
  intervalMs?: number
  maxAttempts?: number
  /** 可注入等待函数（测试用） */
  wait?: (ms: number) => Promise<void>
  onUpdate?: (task: MixdownTask) => void
  signal?: AbortSignal
}

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed'
}

export function normalizeProgress(progress: number | undefined): number {
  if (!Number.isFinite(progress)) return 0
  return Math.min(1, Math.max(0, Number(progress)))
}

/**
 * 轮询直到任务终态。
 *
 * @throws Error 任务失败 / 轮询超时 / 外部取消
 */
export async function pollMixdownTask(
  api: Pick<TimelineApi, 'getMixdown'>,
  projectId: string,
  taskId: string,
  options: MixdownPollOptions = {},
): Promise<MixdownTask> {
  const intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS)
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)
  const wait = options.wait ?? defaultWait

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) throw new Error('混音轮询已取消')
    const task = await api.getMixdown(projectId, taskId)
    options.onUpdate?.(task)
    if (task.status === 'completed') return task
    if (task.status === 'failed') {
      throw new Error(task.error?.trim() || '混音任务失败')
    }
    if (attempt < maxAttempts && intervalMs > 0) await wait(intervalMs)
  }

  throw new Error(`混音任务轮询超时（已轮询 ${maxAttempts} 次）`)
}
