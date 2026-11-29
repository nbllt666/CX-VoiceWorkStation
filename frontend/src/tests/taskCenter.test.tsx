import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskInfo } from '@/api/types'
import { TaskCenter, TaskCenterPanel } from '@/features/library/TaskCenter'
import { resetTaskRuntime, useTaskStore } from '@/stores/taskStore'
import { useUiStore } from '@/stores/uiStore'

const musicMocks = vi.hoisted(() => ({
  listTasks: vi.fn(),
  getTask: vi.fn(),
}))

vi.mock('@/api/music', () => ({
  musicApi: musicMocks,
  DEFAULT_TASK_LIST_LIMIT: 50,
}))

const TASKS: TaskInfo[] = [
  {
    song_id: 'song-running',
    title: '进行中的歌',
    status: 'running',
    stage: 'vocal',
    progress: 0.4,
    error: null,
    steps: [
      { name: 'validate', status: 'completed', error: null, message: '', started_at: null, finished_at: null },
      { name: 'vocal', status: 'running', error: null, message: '', started_at: null, finished_at: null },
      { name: 'mix', status: 'pending', error: null, message: '', started_at: null, finished_at: null },
    ],
  },
  {
    song_id: 'song-done',
    title: '完成的歌',
    status: 'completed',
    stage: 'done',
    progress: 1,
    error: null,
    audio_url: '/api/audio-files/songs/song-done/final.wav',
    steps: [
      { name: 'validate', status: 'completed', error: null, message: '', started_at: null, finished_at: null },
    ],
  },
  {
    song_id: 'song-failed',
    title: '失败的歌',
    status: 'failed',
    stage: 'svc',
    progress: 0.6,
    error: 'SVC 模型未就位',
    steps: [
      { name: 'svc', status: 'failed', error: 'SVC 模型未就位', message: '', started_at: null, finished_at: null },
      { name: 'mix', status: 'skipped', error: null, message: '', started_at: null, finished_at: null },
    ],
  },
]

function renderCenter(sseState: 'idle' | 'connecting' | 'open' | 'fallback' = 'open') {
  const onWatch = vi.fn()
  const onUnwatch = vi.fn()
  const onClearFinished = vi.fn()
  render(
    <TaskCenter
      tasks={TASKS}
      watched={['song-running']}
      sseState={sseState}
      onWatch={onWatch}
      onUnwatch={onUnwatch}
      onClearFinished={onClearFinished}
    />,
  )
  return { onWatch, onUnwatch, onClearFinished }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
  musicMocks.listTasks.mockReset()
  musicMocks.getTask.mockReset()
  resetTaskRuntime()
  useTaskStore.setState({ tasks: {}, watched: [], sseState: 'idle' })
})

describe('TaskCenter', () => {
  it('展示 SSE 状态、stage/progress/steps/error', () => {
    renderCenter('open')
    expect(screen.getByTestId('task-sse-state')).toHaveTextContent('SSE 实时')
    const running = screen.getByTestId('task-song-running')
    expect(running).toHaveTextContent('阶段: vocal')
    expect(running).toHaveTextContent('40%')
    expect(withinTask('song-running')).toContain('歌声')
    expect(withinTask('song-running')).toContain('混音')
    expect(withinTask('song-failed')).toContain('SVC 模型未就位')
  })

  it('SSE 不可用时显示轮询兜底', () => {
    renderCenter('fallback')
    expect(screen.getByTestId('task-sse-state')).toHaveTextContent('轮询兜底')
  })

  it('完成任务提供成品播放器', () => {
    renderCenter()
    const audio = screen.getByTestId('task-audio-song-done')
    expect(audio).toHaveAttribute('src', '/api/audio-files/songs/song-done/final.wav')
    expect(audio).toHaveAttribute('controls')
  })

  it('监听/停止监听/清空已结束交互', () => {
    const { onWatch, onUnwatch, onClearFinished } = renderCenter()
    const running = screen.getByTestId('task-song-running')
    fireEvent.click(within(running).getByRole('button', { name: '停止监听' }))
    expect(onUnwatch).toHaveBeenCalledWith('song-running')

    const failed = screen.getByTestId('task-song-failed')
    fireEvent.click(within(failed).getByRole('button', { name: '监听进度' }))
    expect(onWatch).toHaveBeenCalledWith('song-failed')

    fireEvent.click(screen.getByRole('button', { name: '清空已结束' }))
    expect(onClearFinished).toHaveBeenCalled()
  })
})

function withinTask(songId: string): string {
  return screen.getByTestId(`task-${songId}`).textContent ?? ''
}

/**
 * 14#A-2：任务中心刷新后不能只剩内存 store 里的任务。
 *
 * 旧实现只读 `useTaskStore`（内存），页面刷新 → tasks 归零 → 历史任务全部消失。
 */
const HISTORY_DONE: TaskInfo = {
  song_id: 'song-history',
  title: '历史完成的歌',
  status: 'completed',
  stage: 'done',
  progress: 1,
  error: null,
  created_at: '2026-11-20T10:00:00+08:00',
  audio_url: '/api/audio-files/songs/song-history/final.wav',
}

describe('TaskCenterPanel 历史任务补拉（14#A-2）', () => {
  it('挂载时拉取任务列表，刷新后仍能看到历史任务', async () => {
    musicMocks.listTasks.mockResolvedValue({ tasks: [HISTORY_DONE] })

    render(<TaskCenterPanel />)

    expect(await screen.findByTestId('task-song-history')).toBeInTheDocument()
    expect(withinTask('song-history')).toContain('历史完成的歌')
    expect(screen.getByTestId('task-audio-song-history')).toHaveAttribute(
      'src',
      '/api/audio-files/songs/song-history/final.wav',
    )
    expect(musicMocks.listTasks).toHaveBeenCalledTimes(1)
  })

  it('本地进行中的任务优先保留，不被历史快照覆盖进度', async () => {
    // 后端列表里的同一任务仍是旧进度（0.1），本地 SSE/轮询已推进到 0.4
    musicMocks.listTasks.mockResolvedValue({
      tasks: [{ ...TASKS[0], progress: 0.1, status: 'running' }],
    })
    useTaskStore.setState({ tasks: { 'song-running': TASKS[0] }, watched: [], sseState: 'idle' })

    render(<TaskCenterPanel />)

    await waitFor(() => expect(musicMocks.listTasks).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(withinTask('song-running')).toContain('40%'))
  })

  it('列表端点失败（旧后端/Mock 未覆盖）时静默降级，不影响渲染', async () => {
    musicMocks.listTasks.mockRejectedValue(new Error('404 Mock 未覆盖的端点'))
    useTaskStore.setState({ tasks: { 'song-running': TASKS[0] }, watched: [], sseState: 'idle' })

    render(<TaskCenterPanel />)

    await waitFor(() => expect(musicMocks.listTasks).toHaveBeenCalledTimes(1))
    expect(withinTask('song-running')).toContain('40%')
  })
})
