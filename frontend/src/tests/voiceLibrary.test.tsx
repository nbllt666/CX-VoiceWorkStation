import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { VoiceLibraryPage, mediaUrlForPath } from '@/pages/VoiceLibraryPage'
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

  it('A/B 结果为绝对路径时转成站内代理 URL 并渲染播放器（14#C-1）', async () => {
    apiMocks.list.mockResolvedValue({ status: 'success', items: CARDS })
    audioMocks.upload.mockResolvedValue({
      status: 'success',
      filename: 'ab.wav',
      audio_path: 'data/input/ab.wav',
    })
    apiMocks.ab.mockResolvedValue({
      status: 'success',
      ab: {
        id: 'ab_mock_2',
        status: 'completed',
        voice_ref_id: 'vr_mock_a',
        audio_path: 'data/input/ab.wav',
        engines: { A: 'sovits_svc', B: 'seedvc' },
        // 后端 abtest.py 以 str(Path) 落盘 → 绝对路径（含反斜杠）
        files: {
          A: 'C:\\CX-VoiceWorkStation\\data\\svc-results\\sovits_ab12.wav',
          B: 'D:/vws/data/svc-results/seedvc_ab12.wav',
        },
        ratings: { A: 0, B: 0 },
        created_at: '2026-11-07T18:00:00+08:00',
      },
    })

    renderWithQueryClient(<VoiceLibraryPage />)
    await screen.findByText('清亮女声')
    fireEvent.click(screen.getByRole('button', { name: '对《清亮女声》做 A/B 试听' }))
    await screen.findByRole('button', { name: '运行 A/B' })

    fireEvent.change(screen.getByLabelText('A/B 输入音频上传'), {
      target: { files: [makeAudioFile('ab.wav', 1_000)] },
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '运行 A/B' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: '运行 A/B' }))

    const audioA = await screen.findByTestId('ab-audio-A')
    expect(audioA).toHaveAttribute('src', '/api/audio-files/svc-results/sovits_ab12.wav')
    const audioB = await screen.findByTestId('ab-audio-B')
    expect(audioB).toHaveAttribute('src', '/api/audio-files/svc-results/seedvc_ab12.wav')
  })
})

/**
 * 14#C-1：音频路径 → URL 的纯映射。
 *
 * 旧实现（`abFileUrl`）只认 `http(s)://` 与 `/` 开头，绝对路径一律返回 null
 * → 后端返回绝对路径时播放器整块消失。
 */
describe('mediaUrlForPath（14#C-1）', () => {
  it('http(s) 与同源相对路径原样返回', () => {
    expect(mediaUrlForPath('https://cdn.example.com/a.wav')).toBe('https://cdn.example.com/a.wav')
    expect(mediaUrlForPath('/api/voice-refs/vr_mock_a/preview')).toBe(
      '/api/voice-refs/vr_mock_a/preview',
    )
  })

  it('Windows/Posix 绝对路径按受控类别转成 /api/audio-files/<category>/<rel>', () => {
    expect(mediaUrlForPath('C:\\vws\\data\\svc-results\\sovits_a.wav')).toBe(
      '/api/audio-files/svc-results/sovits_a.wav',
    )
    expect(mediaUrlForPath('/home/u/vws/data/songs/song-1/final.wav')).toBe(
      '/api/audio-files/songs/song-1/final.wav',
    )
    expect(mediaUrlForPath('C:\\vws\\data\\duet\\duet-1\\final.wav')).toBe(
      '/api/audio-files/duet/duet-1/final.wav',
    )
    expect(mediaUrlForPath('C:\\vws\\data\\projects\\proj_1\\mixdowns\\mix_1.wav')).toBe(
      '/api/audio-files/projects/proj_1/mixdowns/mix_1.wav',
    )
  })

  it('A/B 产物（data/voice_refs/ab/<job>/）属受控类别 voice_refs（14#C-1 残余）', () => {
    // abtest.py 以 str(Path) 落盘 → Windows 绝对路径必须能映射到站内代理
    expect(mediaUrlForPath('C:\\CX-VoiceWorkStation\\data\\voice_refs\\ab\\job1\\A.wav')).toBe(
      '/api/audio-files/voice_refs/ab/job1/A.wav',
    )
    expect(mediaUrlForPath('C:\\vws\\data\\voice_refs\\ab\\job1\\B.wav')).toBe(
      '/api/audio-files/voice_refs/ab/job1/B.wav',
    )
  })

  it('中文与空格按路径段百分号编码', () => {
    expect(mediaUrlForPath('C:/vws/data/songs/中文 歌/final.wav')).toBe(
      '/api/audio-files/songs/%E4%B8%AD%E6%96%87%20%E6%AD%8C/final.wav',
    )
  })

  it('不在受控类别内返回 null（不伪造 URL，也不拼 C:\\ 直链）', () => {
    expect(mediaUrlForPath('C:\\vws\\data\\tmp\\job1\\A.wav')).toBeNull()
    expect(mediaUrlForPath('relative/path/mix.wav')).toBeNull()
    expect(mediaUrlForPath('')).toBeNull()
    expect(mediaUrlForPath(undefined)).toBeNull()
  })
})
