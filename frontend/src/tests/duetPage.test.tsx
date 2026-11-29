import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { ApiError } from '@/api/http'
import type { DuetTask } from '@/api/types'
import {
  DUET_POLL_BASE_MS,
  DUET_POLL_MAX_FAILURES,
  DUET_POLL_MAX_MS,
  DuetPage,
  duetPollInterval,
  isDuetTaskGone,
} from '@/pages/DuetPage'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

const duetMocks = vi.hoisted(() => ({
  capability: vi.fn(),
  create: vi.fn(),
  getTask: vi.fn(),
}))

vi.mock('@/api/duet', () => ({ duetApi: duetMocks }))

const COMPLETED_TASK: DuetTask = {
  task_id: 'duet-task-1',
  created_at: '2026-11-01T10:00:00+08:00',
  status: 'completed',
  stage: 'done',
  progress: 1,
  stages: {
    separate: 'completed',
    split: 'completed',
    analyze: 'completed',
    svc_a: 'completed',
    svc_b: 'completed',
    mix: 'completed',
  },
  transposes: {
    a: 2,
    b: -1,
    source: 'auto',
    source_a: 'auto',
    source_b: 'auto',
    notes: ['B 声部画像不可得，已回退'],
  },
  analysis: {},
  notes: ['Mock 任务'],
  error: null,
  finished_at: '2026-11-01T10:02:00+08:00',
  params: {
    audio_path: 'data/input/mock_audio.wav',
    auto_transpose: true,
    gain_a: 1,
    gain_b: 1,
    accompaniment_gain: 0.8,
  },
  files: { final: 'final.wav' },
  audio_url: '/api/audio-files/duet/duet-task-1/final.wav',
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  duetMocks.capability.mockReset()
  duetMocks.create.mockReset()
  duetMocks.getTask.mockReset()
})

async function uploadSourceAudio(): Promise<void> {
  fireEvent.change(screen.getByLabelText('选择音频文件'), {
    target: { files: [makeAudioFile('duet.wav', 1_000)] },
  })
  await waitFor(() => {
    expect(screen.getByText('data/input/mock_audio.wav')).toBeInTheDocument()
  })
}

describe('合唱页', () => {
  it('分离未就绪时展示 503 指引并禁用提交', async () => {
    duetMocks.capability.mockResolvedValue({
      status: 'success',
      enabled: true,
      separation_ready: false,
      hint: '请执行 python tools/setup_separation.py --clone',
    })

    renderWithQueryClient(<DuetPage />)

    expect(await screen.findByText('分离引擎未就绪')).toBeInTheDocument()
    expect(
      screen.getAllByText('请执行 python tools/setup_separation.py --clone').length,
    ).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '提交合唱任务' })).toBeDisabled()
  })

  it('提交后轮询显示阶段/实际 transpose 与成品播放', async () => {
    duetMocks.capability.mockResolvedValue({
      status: 'success',
      enabled: true,
      separation_ready: true,
    })
    duetMocks.create.mockResolvedValue({ status: 'accepted', task_id: 'duet-task-1' })
    duetMocks.getTask.mockResolvedValue(COMPLETED_TASK)

    renderWithQueryClient(<DuetPage />)

    await uploadSourceAudio()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '提交合唱任务' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: '提交合唱任务' }))

    await waitFor(() => {
      expect(screen.getByText('duet-task-1')).toBeInTheDocument()
    })
    expect(screen.getByText('+2 半音')).toBeInTheDocument()
    expect(screen.getByText('-1 半音')).toBeInTheDocument()
    expect(screen.getAllByText('成品播放').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('成品播放')).toHaveAttribute(
      'src',
      '/api/audio-files/duet/duet-task-1/final.wav',
    )
  })

  it('提交返回 503 时展示分离引擎指引', async () => {
    duetMocks.capability.mockResolvedValue({
      status: 'success',
      enabled: true,
      separation_ready: true,
    })
    duetMocks.create.mockRejectedValue(
      new ApiError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: '分离引擎未就绪，请执行 python tools/setup_separation.py --clone',
      }),
    )

    renderWithQueryClient(<DuetPage />)
    await uploadSourceAudio()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '提交合唱任务' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: '提交合唱任务' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('分离引擎未就绪')
    })
    expect(screen.getByText('分离引擎未就绪')).toBeInTheDocument()
  })

  it('任务 404 视为终态：停止轮询 + 可读提示 + 重试入口（14#E-1）', async () => {
    duetMocks.capability.mockResolvedValue({
      status: 'success',
      enabled: true,
      separation_ready: true,
    })
    duetMocks.create.mockResolvedValue({ status: 'accepted', task_id: 'duet-task-gone' })
    duetMocks.getTask.mockRejectedValue(
      new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: '任务不存在: duet-task-gone',
      }),
    )

    renderWithQueryClient(<DuetPage />)
    await uploadSourceAudio()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '提交合唱任务' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: '提交合唱任务' }))

    // 可读提示 + 重试入口（原来只有 "任务信息不可得" 且背后仍在 2s 轮询）
    expect(await screen.findByText(/任务不存在: duet-task-gone/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()

    // 旧实现每 2s 续轮询：等待超过一个轮询周期后调用次数必须不再增长
    const callsAfterNotFound = duetMocks.getTask.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, DUET_POLL_BASE_MS + 400))
    expect(duetMocks.getTask.mock.calls.length).toBe(callsAfterNotFound)
  }, 12_000)
})

/**
 * 14#E-1：轮询间隔决策是纯函数，逐分支锁定。
 *
 * 旧实现只看 `data`（`!data → 2000`），404 与连续失败都会无限续轮询。
 */
describe('duetPollInterval（14#E-1）', () => {
  const notFound = new ApiError({ status: 404, code: 'NOT_FOUND', message: '任务不存在: t1' })

  it('404 识别为终态并停止轮询', () => {
    expect(isDuetTaskGone(notFound)).toBe(true)
    expect(duetPollInterval({ hasData: false, error: notFound })).toBe(false)
    // 即使上一轮仍有快照，404 也是终态
    expect(duetPollInterval({ hasData: true, status: 'running', error: notFound })).toBe(false)
  })

  it('completed / failed 停止轮询', () => {
    expect(duetPollInterval({ hasData: true, status: 'completed' })).toBe(false)
    expect(duetPollInterval({ hasData: true, status: 'failed' })).toBe(false)
  })

  it('运行中维持基线 2s', () => {
    expect(duetPollInterval({ hasData: true, status: 'running' })).toBe(DUET_POLL_BASE_MS)
    expect(duetPollInterval({ hasData: true, status: 'pending' })).toBe(DUET_POLL_BASE_MS)
  })

  it('尚无快照时指数退避并封顶，连续失败达上限即停', () => {
    expect(duetPollInterval({ hasData: false, failureCount: 0 })).toBe(DUET_POLL_BASE_MS)
    expect(duetPollInterval({ hasData: false, failureCount: 1 })).toBe(4_000)
    expect(duetPollInterval({ hasData: false, failureCount: 3 })).toBe(16_000)
    expect(duetPollInterval({ hasData: false, failureCount: 4 })).toBe(DUET_POLL_MAX_MS)
    expect(duetPollInterval({ hasData: false, failureCount: 5 })).toBe(DUET_POLL_MAX_MS)
    expect(duetPollInterval({ hasData: false, failureCount: DUET_POLL_MAX_FAILURES })).toBe(false)
    // 非 404 的普通错误不会被当作终态
    expect(
      duetPollInterval({
        hasData: false,
        error: new ApiError({ status: 500, code: 'SERVER_ERROR', message: 'boom' }),
        failureCount: 1,
      }),
    ).toBe(4_000)
  })
})
