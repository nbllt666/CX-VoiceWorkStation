import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { AudioTimelinePanel, TimelineEditor } from '@/features/timeline'
import { resetTimelineStore, useProjectStore } from '@/features/timeline/useProjectStore'
import type { TimelineAsset, TimelineTrack } from '@/features/timeline/types'

const asset: TimelineAsset = {
  id: 'asset_1',
  filename: 'vox.wav',
  path: 'assets/asset_1.wav',
  duration: 4,
  sample_rate: 44100,
  channels: 2,
}

const track: TimelineTrack = {
  id: 'track_audio_1',
  name: '音频轨 1',
  type: 'audio',
  muted: false,
  solo: false,
  gain: 1,
  clips: [
    {
      id: 'clip_1',
      asset_id: 'asset_1',
      start: 1,
      trim_in: 0,
      trim_out: 3,
      gain: 1,
      fade_in: 0.2,
      fade_out: 0.3,
    },
  ],
}

function seedProject() {
  useProjectStore.setState({
    project: {
      id: 'proj_1',
      title: '测试工程',
      sample_rate: 44100,
      created_at: '2026-11-01T00:00:00+08:00',
      updated_at: '2026-11-01T00:00:00+08:00',
      tracks: [track],
      assets: [asset],
    },
    projects: [{ id: 'proj_1', title: '测试工程' }],
    selection: null,
    dirty: false,
    error: null,
  })
}

beforeEach(() => {
  resetTimelineStore()
})

describe('TimelineEditor 渲染', () => {
  it('渲染标尺、轨道头、片段与混音导出区', () => {
    seedProject()
    render(<TimelineEditor />)

    expect(screen.getByTestId('timeline-editor')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-ruler')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-track-header')).toBeInTheDocument()
    expect(screen.getByText('音频轨 1')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-clip-clip_1')).toBeInTheDocument()
    expect(screen.getByTestId('timeline-mixdown')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出 WAV' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '本地监听' })).toBeInTheDocument()
  })

  it('选中片段后展示增益/淡入淡出与切割删除操作', () => {
    seedProject()
    useProjectStore.setState({ selection: { trackId: 'track_audio_1', clipId: 'clip_1' } })
    render(<TimelineEditor />)

    expect(screen.getByRole('slider', { name: '增益' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: '淡入' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: '淡出' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '在播放头切割' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除片段' })).toBeInTheDocument()
    expect(screen.getAllByText('vox.wav').length).toBeGreaterThan(0)
  })

  it('无工程时显示选择工程提示', () => {
    render(<TimelineEditor />)
    expect(screen.getByText('请选择或新建工程后开始编辑时间线。')).toBeInTheDocument()
  })
})

describe('AudioTimelinePanel 渲染', () => {
  it('渲染面板并完成（Mock）工程列表加载', async () => {
    render(<AudioTimelinePanel />)
    expect(screen.getByTestId('audio-timeline-panel')).toBeInTheDocument()
    await waitFor(() => expect(useProjectStore.getState().loading).toBe(false))
    expect(screen.getByLabelText('选择工程')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新建工程' })).toBeInTheDocument()
  })
})
