import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { CoverPage } from '@/pages/CoverPage'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

async function uploadSourceAudio(): Promise<void> {
  fireEvent.change(screen.getByLabelText('选择音频文件'), {
    target: { files: [makeAudioFile('voice.wav', 1_000)] },
  })
  await waitFor(() => {
    expect(screen.getByText('data/input/mock_audio.wav')).toBeInTheDocument()
  })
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
})
