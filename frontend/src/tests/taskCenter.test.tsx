import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskInfo } from '@/api/types'
import { TaskCenter } from '@/features/library/TaskCenter'
import { useUiStore } from '@/stores/uiStore'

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
