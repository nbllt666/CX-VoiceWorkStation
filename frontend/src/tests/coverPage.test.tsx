import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { CoverPage } from '@/pages/CoverPage'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
})

describe('翻唱页', () => {
  it('上传 → 音域分析（分离标记/推荐转调/音域警告）→ SVC 推理播放与下载', async () => {
    renderWithQueryClient(<CoverPage />)

    await waitFor(() => {
      expect(screen.getByText('mock-voice-a')).toBeInTheDocument()
    })

    fireEvent.change(screen.getByLabelText('选择音频文件'), {
      target: { files: [makeAudioFile('voice.wav', 1_000)] },
    })
    await waitFor(() => {
      expect(screen.getByText('data/input/mock_audio.wav')).toBeInTheDocument()
    })

    const modelSelects = screen.getAllByRole('combobox')
    fireEvent.change(modelSelects[0], { target: { value: 'mock-svc-model' } })

    fireEvent.click(screen.getByRole('button', { name: '音域分析' }))

    expect(await screen.findByText('推荐转调 2 半音')).toBeInTheDocument()
    expect(screen.getByText('已使用人声分离')).toBeInTheDocument()
    expect(screen.getByText(/音域警告/)).toBeInTheDocument()
    expect(screen.getAllByText('中位 MIDI').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'SVC 推理' }))

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '推理结果', level: 3 })).toBeInTheDocument()
    })
    expect(screen.getByRole('link', { name: '下载' })).toHaveAttribute(
      'href',
      '/api/audio-files/svc-results/converted_mock.wav',
    )
  })
})
