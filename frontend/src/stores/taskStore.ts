import { create } from 'zustand'
import { isSseEnabled, subscribeEvents } from '@/api/events'
import { isApiError, isMockEnabled } from '@/api/http'
import { musicApi } from '@/api/music'
import type { ServerEvent, TaskInfo } from '@/api/types'

export type SseState = 'idle' | 'connecting' | 'open' | 'fallback'

interface TaskState {
  tasks: Record<string, TaskInfo>
  watched: string[]
  sseState: SseState
  upsertTask: (task: TaskInfo) => void
  watchTask: (songId: string) => void
  unwatchTask: (songId: string) => void
  startSse: () => void
  stopSse: () => void
  clearFinished: () => void
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const attempts = new Map<string, number>()
let closeSse: (() => void) | null = null
let sseStarted = false
let sseFailures = 0

function clearTimer(songId: string): void {
  const timer = timers.get(songId)
  if (timer) {
    clearTimeout(timer)
    timers.delete(songId)
  }
  attempts.delete(songId)
}

const TASK_EVENT_TYPES = new Set(['task', 'message', 'task.updated'])

function extractTask(event: ServerEvent): TaskInfo | null {
  const data = event.data
  if (!TASK_EVENT_TYPES.has(event.type)) return null
  if (data && typeof data === 'object' && 'song_id' in data) {
    return data as unknown as TaskInfo
  }
  const nested = data?.task
  if (nested && typeof nested === 'object' && 'song_id' in (nested as Record<string, unknown>)) {
    return nested as unknown as TaskInfo
  }
  return null
}

function isTerminal(task: TaskInfo): boolean {
  return task.status === 'completed' || task.status === 'failed'
}

export const useTaskStore = create<TaskState>((set, get) => ({
  tasks: {},
  watched: [],
  sseState: 'idle',

  upsertTask: (task) =>
    set((state) => ({ tasks: { ...state.tasks, [task.song_id]: task } })),

  watchTask: (songId) => {
    if (get().watched.includes(songId)) return
    set((state) => ({ watched: [...state.watched, songId] }))
    void pollTask(songId)
    if (!isMockEnabled()) get().startSse()
  },

  unwatchTask: (songId) => {
    clearTimer(songId)
    set((state) => ({ watched: state.watched.filter((id) => id !== songId) }))
  },

  startSse: () => {
    if (sseStarted) return
    if (isMockEnabled() || !isSseEnabled()) {
      set({ sseState: 'fallback' })
      return
    }
    sseStarted = true
    sseFailures = 0
    set({ sseState: 'connecting' })
    closeSse = subscribeEvents({
      onOpen: () => set({ sseState: 'open' }),
      onEvent: (event) => {
        const task = extractTask(event)
        if (task) get().upsertTask(task)
      },
      onError: () => {
        sseFailures += 1
        // 三次失败后关闭 SSE，完全交给轮询兜底（单 worker 重启场景）
        if (sseFailures >= 3) {
          closeSse?.()
          closeSse = null
          sseStarted = false
          set({ sseState: 'fallback' })
        }
      },
    })
  },

  stopSse: () => {
    closeSse?.()
    closeSse = null
    sseStarted = false
    sseFailures = 0
    set({ sseState: 'idle' })
  },

  clearFinished: () =>
    set((state) => {
      const tasks: Record<string, TaskInfo> = {}
      Object.entries(state.tasks).forEach(([id, task]) => {
        if (!isTerminal(task)) tasks[id] = task
      })
      return { tasks }
    }),
}))

async function pollTask(songId: string): Promise<void> {
  try {
    const task = await musicApi.getTask(songId)
    useTaskStore.getState().upsertTask(task)
    if (isTerminal(task)) {
      clearTimer(songId)
      useTaskStore.setState((state) => ({
        watched: state.watched.filter((id) => id !== songId),
      }))
      return
    }
    attempts.set(songId, 0)
    schedulePoll(songId, 2_000)
  } catch (error) {
    // 歌曲已删除（404）时停止轮询，避免刷新后按 10s 无限重试
    if (isApiError(error) && error.status === 404) {
      clearTimer(songId)
      useTaskStore.setState((state) => ({
        watched: state.watched.filter((id) => id !== songId),
      }))
      return
    }
    const attempt = (attempts.get(songId) ?? 0) + 1
    attempts.set(songId, attempt)
    const delay = Math.min(10_000, 2_000 * 2 ** Math.min(attempt, 2))
    schedulePoll(songId, delay)
  }
}

function schedulePoll(songId: string, delayMs: number): void {
  if (timers.has(songId)) return
  const timer = setTimeout(() => {
    timers.delete(songId)
    void pollTask(songId)
  }, delayMs)
  timers.set(songId, timer)
}

/** 测试辅助：清空所有轮询计时器与 SSE 连接 */
export function resetTaskRuntime(): void {
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
  attempts.clear()
  closeSse?.()
  closeSse = null
  sseStarted = false
  sseFailures = 0
}
