import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SongSummary, TaskInfo } from '@/api/types'
import { SongLibrary } from '@/features/library/SongLibrary'
import { SynthesizeDialog } from '@/features/library/SynthesizeDialog'
import { ExportMenu } from '@/features/compose/ExportMenu'
import { useUiStore } from '@/stores/uiStore'
import { renderWithQueryClient } from './testUtils'

const SONGS: SongSummary[] = [
  {
    song_id: 'song-done',
    title: '完成的歌',
    status: 'completed',
    stage: 'done',
    progress: 1,
    created_at: '2026-10-31T09:00:00+08:00',
    audio_url: '/api/audio-files/songs/song-done/final.wav',
  },
  {
    song_id: 'song-running',
    title: '进行中的歌',
    status: 'running',
    stage: 'vocal',
    progress: 0.4,
    created_at: '2026-10-31T09:05:00+08:00',
    audio_url: null,
  },
]

const DETAIL: TaskInfo = {
  song_id: 'song-done',
  title: '完成的歌',
  status: 'completed',
  stage: 'done',
  progress: 1,
  created_at: '2026-10-31T09:00:00+08:00',
  finished_at: '2026-10-31T09:02:00+08:00',
  audio_url: '/api/audio-files/songs/song-done/final.wav',
  score: { title: '完成的歌', bpm: 96, melody: [{ pitch: 'C4', beats: 1 }] },
  params: { svc_model: '', speaker_id: 0, transpose: 0, vocal_gain: 1, accompaniment_gain: 0.8 },
  steps: [
    { name: 'validate', status: 'completed', error: null, message: '', started_at: null, finished_at: null },
    { name: 'mix', status: 'completed', error: null, message: '', started_at: null, finished_at: null },
  ],
  files: { final_wav: 'songs/song-done/final.wav' },
}

function renderSongLibrary(overrides: Partial<Parameters<typeof SongLibrary>[0]> = {}) {
  const callbacks = {
    onRefresh: vi.fn(),
    onSelect: vi.fn(),
    onCloseDetail: vi.fn(),
    onDelete: vi.fn(),
    onDownload: vi.fn(),
    onExport: vi.fn(),
  }
  render(
    <SongLibrary
      songs={SONGS}
      selectedId="song-done"
      detail={DETAIL}
      {...callbacks}
      {...overrides}
    />,
  )
  return callbacks
}

beforeEach(() => {
  vi.clearAllMocks()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('SongLibrary', () => {
  it('列表展示状态与进度；运行中歌曲禁用删除并展示 409 文案', () => {
    renderSongLibrary()
    expect(screen.getAllByText('完成的歌').length).toBeGreaterThan(0)
    expect(screen.getByText('进行中的歌')).toBeInTheDocument()
    const runningRow = screen.getByText('进行中的歌').closest('tr') as HTMLElement
    const deleteButton = within(runningRow).getByRole('button', { name: '删除' })
    expect(deleteButton).toBeDisabled()
    expect(deleteButton).toHaveTextContent('任务进行中，不可删除（HTTP 409）')
    expect(deleteButton).toHaveAttribute('title', '运行中的歌曲不可删除')
  })

  it('详情：成品播放、下载、WAV/MIDI/MusicXML 导出（MP3 条件显示）', () => {
    const cb = renderSongLibrary()
    expect(screen.getByTestId('song-detail-audio')).toHaveAttribute(
      'src',
      '/api/audio-files/songs/song-done/final.wav',
    )
    expect(screen.getByText('96')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '下载成品' }))
    expect(cb.onDownload).toHaveBeenCalledWith('song-done')
    fireEvent.click(screen.getByRole('button', { name: '导出 WAV' }))
    expect(cb.onExport).toHaveBeenCalledWith('song-done', 'wav')
    expect(screen.queryByRole('button', { name: '导出 MP3' })).not.toBeInTheDocument()
  })

  it('MP3 可用时条件显示', () => {
    const cb = renderSongLibrary({ mp3Available: true })
    fireEvent.click(screen.getByRole('button', { name: '导出 MP3' }))
    expect(cb.onExport).toHaveBeenCalledWith('song-done', 'mp3')
  })

  it('选择歌曲与删除交互', () => {
    const cb = renderSongLibrary({ selectedId: null, detail: null })
    fireEvent.click(screen.getByRole('button', { name: '查看《进行中的歌》详情' }))
    expect(cb.onSelect).toHaveBeenCalledWith('song-running')
    const doneRow = screen.getAllByText('完成的歌')[0].closest('tr') as HTMLElement
    fireEvent.click(within(doneRow).getByRole('button', { name: '删除' }))
    expect(cb.onDelete).toHaveBeenCalledWith('song-done')
  })
})

describe('ExportMenu', () => {
  it('常驻三格式，MP3 默认隐藏', () => {
    const onExport = vi.fn()
    render(<ExportMenu onExport={onExport} />)
    expect(screen.getAllByRole('button')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: '导出 MIDI' }))
    expect(onExport).toHaveBeenCalledWith('midi')
  })

  it('busy/disabled 状态阻止重复导出', () => {
    const onExport = vi.fn()
    render(<ExportMenu onExport={onExport} busyFormat="wav" />)
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
  })
})

describe('SynthesizeDialog', () => {
  it('提交引擎/SVC/transpose/增益参数', async () => {
    const onSubmit = vi.fn()
    const onClose = vi.fn()
    renderWithQueryClient(
      <SynthesizeDialog
        open
        title="完成的歌"
        models={[
          { name: 'voice-a', path: 'data/models/voice-a', created: 0, g_model: null, d_model: null },
        ]}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByRole('dialog', { name: '歌曲合成' })).toBeInTheDocument()
    await screen.findByRole('option', { name: /So-VITS-SVC/ })
    fireEvent.change(screen.getByLabelText('SVC 模型'), { target: { value: 'data/models/voice-a' } })
    fireEvent.change(screen.getByLabelText('变调（半音）'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('歌声增益'), { target: { value: '1.2' } })
    fireEvent.click(screen.getByRole('button', { name: '提交合成' }))
    expect(onSubmit).toHaveBeenCalledWith({
      engine: 'sovits_svc',
      svc_model: 'data/models/voice-a',
      speaker_id: 0,
      transpose: 3,
      vocal_gain: 1.2,
      accompaniment_gain: 0.8,
      voice_ref_id: '',
      reference_audio_path: '',
    })
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('open=false 时不渲染', () => {
    renderWithQueryClient(
      <SynthesizeDialog open={false} models={[]} onClose={vi.fn()} onSubmit={vi.fn()} />,
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
