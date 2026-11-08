import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { VoiceLibraryPage } from '@/pages/VoiceLibraryPage'
import type { VoiceRefSummary } from '@/api/types'
import { useUiStore } from '@/stores/uiStore'
import { makeAudioFile, renderWithQueryClient } from './testUtils'

const apiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  importFile: vi.fn(),
  remove: vi.fn(),
  exportUrl: vi.fn((id: string) => `/api/voice-refs/${id}/export`),
  previewUrl: vi.fn((id: string) => `/api/voice-refs/${id}/preview`),
  ab: vi.fn(),
}))

const audioMocks = vi.hoisted(() => ({ upload: vi.fn() }))

vi.mock('@/api/voiceRefs', () => ({ voiceRefsApi: apiMocks }))
vi.mock('@/api/audio', () => ({ audioApi: { upload: audioMocks.upload } }))

const CARDS: VoiceRefSummary[] = [
  {
    id: 'vr_mock_a',
    name: '清亮女声',
    tags: ['女声', '清亮'],
    quality: { score: 86, issues: [] },
    pitch: { median_hz: 210.5, p10_hz: 180.2, p90_hz: 264.8, voiced_ratio: 0.72 },
    engines: ['sovits_svc', 'seedvc'],
    created_at: '2026-11-05T10:00:00+08:00',
  },
  {
    id: 'vr_mock_b',
    name: '低沉男声',
    tags: ['男声'],
    quality: { score: 64, issues: ['时长偏短'] },
    pitch: { median_hz: 118.4, p10_hz: 96.1, p90_hz: 146.7, voiced_ratio: 0.61 },
    engines: ['sovits_svc'],
    created_at: '2026-11-06T09:30:00+08:00',
  },
]

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN' })
  apiMocks.list.mockReset()
  apiMocks.create.mockReset()
  apiMocks.importFile.mockReset()
  apiMocks.remove.mockReset()
  apiMocks.ab.mockReset()
  audioMocks.upload.mockReset()
})

describe('音色库页面', () => {
  it('列表展示标签/质量分/音域与试听入口', async () => {
    apiMocks.list.mockResolvedValue({ status: 'success', items: CARDS })
    renderWithQueryClient(<VoiceLibraryPage />)

    expect(await screen.findByText('清亮女声')).toBeInTheDocument()
    expect(screen.getByText('低沉男声')).toBeInTheDocument()
    expect(screen.getByText('质量 86')).toBeInTheDocument()
    expect(screen.getByText('质量 64')).toBeInTheDocument()
    expect(screen.getByText('女声')).toBeInTheDocument()
    expect(screen.getByText('180–265 Hz')).toBeInTheDocument()
    expect(screen.getByTestId('voice-preview-vr_mock_a')).toHaveAttribute(
      'src',
      '/api/voice-refs/vr_mock_a/preview',
    )
    expect(screen.getAllByRole('link', { name: '导出' })[0]).toHaveAttribute(
      'href',
      '/api/voice-refs/vr_mock_a/export',
    )
  })

  it('A/B 上传输入音频、评分并提交', async () => {
    apiMocks.list.mockResolvedValue({ status: 'success', items: CARDS })
    audioMocks.upload.mockResolvedValue({
      status: 'success',
      filename: 'ab.wav',
      audio_path: 'data/input/ab.wav',
    })
    apiMocks.ab.mockResolvedValue({
      status: 'success',
      ab: {
        id: 'ab_mock_1',
        status: 'completed',
        voice_ref_id: 'vr_mock_a',
        audio_path: 'data/input/ab.wav',
        engines: { A: 'sovits_svc', B: 'seedvc' },
        files: {
          A: '/api/voice-refs/vr_mock_a/preview',
          B: '/api/voice-refs/vr_mock_a/preview',
        },
        ratings: { A: 4, B: 5 },
        created_at: '2026-11-07T18:00:00+08:00',
      },
    })

    renderWithQueryClient(<VoiceLibraryPage />)
    await screen.findByText('清亮女声')

    fireEvent.click(screen.getByRole('button', { name: '对《清亮女声》做 A/B 试听' }))

    const runButton = await screen.findByRole('button', { name: '运行 A/B' })
    expect(runButton).toBeDisabled()

    fireEvent.change(screen.getByLabelText('A 评分'), { target: { value: '4' } })
    fireEvent.change(screen.getByLabelText('B 评分'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('A/B 输入音频上传'), {
      target: { files: [makeAudioFile('ab.wav', 1_000)] },
    })

    await waitFor(() => {
      expect(screen.getByText(/data\/input\/ab\.wav/)).toBeInTheDocument()
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '运行 A/B' })).toBeEnabled()
    })

    fireEvent.click(screen.getByRole('button', { name: '运行 A/B' }))
    await waitFor(() => {
      expect(apiMocks.ab).toHaveBeenCalledWith('vr_mock_a', {
        audio_path: 'data/input/ab.wav',
        engine_a: 'sovits_svc',
        engine_b: 'seedvc',
        ratings: { A: 4, B: 5 },
      })
    })
    expect(await screen.findByText('A/B 结果')).toBeInTheDocument()
  })

  it('导入包入口调用 import 接口', async () => {
    apiMocks.list.mockResolvedValue({ status: 'success', items: [] })
    apiMocks.importFile.mockResolvedValue({ status: 'success', imported: [] })

    renderWithQueryClient(<VoiceLibraryPage />)
    await waitFor(() => {
      expect(screen.getByLabelText('音色卡导入包')).toBeInTheDocument()
    })

    const file = new File(['zip'], 'library.cxvoicelib')
    fireEvent.change(screen.getByLabelText('音色卡导入包'), { target: { files: [file] } })

    await waitFor(() => {
      expect(apiMocks.importFile).toHaveBeenCalledWith(file)
    })
  })
})
