import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { coverApi } from '@/api/cover'
import type { CoverAnalyzeTask } from '@/api/cover'
import type { CoverAnalysisResult } from '@/api/types'
import { CoverPage } from '@/pages/CoverPage'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function uploadSourceAudio(): Promise<void> {
  fireEvent.change(screen.getByLabelText('选择音频文件'), {
    target: { files: [makeAudioFile('voice.wav', 1_000)] },
  })
  await waitFor(() => {
    expect(screen.getByText('data/input/mock_audio.wav')).toBeInTheDocument()
  })
}

function makeResult(overrides: Partial<CoverAnalysisResult> = {}): CoverAnalysisResult {
  return {
    status: 'success',
    audio_path: 'data/input/mock_audio.wav',
    separation_used: true,
    profile: {
      f0_median_hz: 440,
      f0_median_midi: 69,
      range_low_midi: 64,
      range_high_midi: 74,
      range_span_semitones: 10,
      voiced_ratio: 0.8,
    },
    ...overrides,
  }
}

function makeTask(overrides: Partial<CoverAnalyzeTask> = {}): CoverAnalyzeTask {
  return {
    task_id: 'task-1',
    status: 'running',
    progress: 10,
    stage: 'validating',
    ...overrides,
  }
}

describe('翻唱页', () => {
  it('上传 → 音域分析（分离标记/推荐转调/音域警告）→ SVC 推理播放与下载', async () => {
    renderWithQueryClient(<CoverPage />)

    await waitFor(() => {
      expect(screen.getByText('mock-voice-a')).toBeInTheDocument()
    })

    await uploadSourceAudio()

    fireEvent.change(screen.getByLabelText('目标模型'), { target: { value: 'mock-svc-model' } })
    fireEvent.click(screen.getByRole('button', { name: '音域分析' }))

    expect(await screen.findByText('推荐转调 2 半音')).toBeInTheDocument()
    expect(screen.getByText('已使用人声分离')).toBeInTheDocument()
    expect(screen.getByText(/音域警告/)).toBeInTheDocument()
    expect(screen.getAllByText('中位 MIDI').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByLabelText('SVC 模型'), { target: { value: 'mock-svc-model' } })
    fireEvent.click(screen.getByRole('button', { name: 'SVC 推理' }))

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '推理结果', level: 3 })).toBeInTheDocument()
    })
    expect(screen.getByRole('link', { name: '下载' })).toHaveAttribute(
      'href',
      '/api/audio-files/svc-results/converted_mock.wav',
    )
  })

  it('零样本引擎缺音色时禁用推理并在选卡后恢复', async () => {
    renderWithQueryClient(<CoverPage />)
    await uploadSourceAudio()

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Seed-VC/ })).toBeInTheDocument()
    })
    fireEvent.change(screen.getByLabelText('SVC 引擎'), { target: { value: 'seedvc' } })

    const inferButton = screen.getByRole('button', { name: 'SVC 推理' })
    expect(inferButton).toBeDisabled()
    expect(screen.getByText('零样本引擎需要选择音色卡或临时上传参考音频')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByLabelText('音色卡 / 参考音频')).toBeInTheDocument()
    })
    fireEvent.change(screen.getByLabelText('音色卡 / 参考音频'), {
      target: { value: 'vr_mock_a' },
    })
    expect(screen.getByRole('button', { name: 'SVC 推理' })).toBeEnabled()
  })

  it('未就绪引擎禁用选项并展示原因与安装提示', async () => {
    renderWithQueryClient(<CoverPage />)

    await waitFor(() => {
      expect(screen.getByTestId('engine-status-yingmusic')).toBeInTheDocument()
    })
    expect(screen.getByTestId('engine-badge-yingmusic')).toHaveTextContent('未就绪')
    expect(screen.getByRole('option', { name: /YingMusic-SVC/ })).toBeDisabled()
    expect(screen.getByText(/引擎目录缺失/)).toBeInTheDocument()
    expect(
      screen.getByText('python tools/install_svc_engine.py --engine yingmusic'),
    ).toBeInTheDocument()
  })

  it('异步分析：提交 → 轮询阶段/进度 → 成功渲染', async () => {
    const startSpy = vi
      .spyOn(coverApi, 'analyzeStart')
      .mockResolvedValue({ status: 'accepted', task_id: 'task-1' })
    const taskSpy = vi
      .spyOn(coverApi, 'analyzeTask')
      .mockResolvedValueOnce(makeTask({ progress: 55, stage: 'separating' }))
      .mockResolvedValueOnce(
        makeTask({ status: 'success', progress: 100, stage: 'done', result: makeResult() }),
      )

    renderWithQueryClient(<CoverPage />)
    await uploadSourceAudio()
    fireEvent.click(screen.getByRole('button', { name: '音域分析' }))

    // 首轮轮询即显示真实阶段（分离人声 55%）
    expect(await screen.findByTestId('cover-analyze-stage')).toHaveTextContent('分离人声')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '55')
    // 取消按钮在 running 态可见
    expect(screen.getByRole('button', { name: '取消分析' })).toBeInTheDocument()

    // 第二轮轮询 success → 结果面板
    expect(await screen.findByText('已使用人声分离', {}, { timeout: 5_000 })).toBeInTheDocument()
    expect(screen.getByText('源音频画像')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(taskSpy).toHaveBeenCalledTimes(2)
  })

  it('异步分析：取消调用 DELETE 并渲染已取消终态', async () => {
    vi.spyOn(coverApi, 'analyzeStart').mockResolvedValue({
      status: 'accepted',
      task_id: 'task-2',
    })
    vi.spyOn(coverApi, 'analyzeTask').mockResolvedValue(
      makeTask({ task_id: 'task-2', progress: 55, stage: 'separating' }),
    )
    const cancelSpy = vi
      .spyOn(coverApi, 'cancelAnalyze')
      .mockResolvedValue(makeTask({ task_id: 'task-2', status: 'cancelled' }))

    renderWithQueryClient(<CoverPage />)
    await uploadSourceAudio()
    fireEvent.click(screen.getByRole('button', { name: '音域分析' }))

    fireEvent.click(await screen.findByRole('button', { name: '取消分析' }))

    expect(await screen.findByTestId('cover-analyze-cancelled')).toHaveTextContent(
      '已取消分析（未返回结果）',
    )
    expect(cancelSpy).toHaveBeenCalledWith('task-2')
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('异步分析：失败态展示服务端可读原因', async () => {
    vi.spyOn(coverApi, 'analyzeStart').mockResolvedValue({
      status: 'accepted',
      task_id: 'task-3',
    })
    vi.spyOn(coverApi, 'analyzeTask').mockResolvedValue(
      makeTask({
        task_id: 'task-3',
        status: 'failed',
        progress: 55,
        stage: 'separating',
        error: '分离引擎未就绪（engines/demucs 缺失）。请执行 python tools/setup_separation.py --clone',
      }),
    )

    renderWithQueryClient(<CoverPage />)
    await uploadSourceAudio()
    fireEvent.click(screen.getByRole('button', { name: '音域分析' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('音域分析失败')
    expect(alert).toHaveTextContent('setup_separation.py')
  })
})
