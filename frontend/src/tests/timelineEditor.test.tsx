import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AudioTimelinePanel, TimelineEditor } from '@/features/timeline'
import { resetTimelineStore, useProjectStore } from '@/features/timeline/useProjectStore'
import type { TimelineApi } from '@/features/timeline/api'
import type { TimelineAsset, TimelineTrack } from '@/features/timeline/types'
import type { ProjectUpdatePayload } from '@/features/timeline/types'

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

  it('有未保存修改时切换工程弹出确认框，取消后留在原工程', async () => {
    seedProject()
    const panelApi = {
      listProjects: vi.fn(async () => [
        { id: 'proj_1', title: '工程A' },
        { id: 'proj_2', title: '工程B' },
      ]),
      getProject: vi.fn(async (id: string) => ({
        ...useProjectStore.getState().project!,
        id,
        title: '工程B',
      })),
      updateProject: vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
        ...useProjectStore.getState().project!,
        ...payload,
      })),
    } as unknown as TimelineApi

    render(<AudioTimelinePanel api={panelApi} />)
    await waitFor(() => expect(useProjectStore.getState().projects).toHaveLength(2))
    act(() => useProjectStore.setState({ dirty: true }))

    const select = screen.getByLabelText('选择工程')
    await waitFor(() => expect(select).toHaveValue('proj_1'))
    fireEvent.change(select, { target: { value: 'proj_2' } })

    const dialog = await screen.findByTestId('timeline-switch-confirm')
    expect(dialog).toBeInTheDocument()
    expect(useProjectStore.getState().project?.id).toBe('proj_1')

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(screen.queryByTestId('timeline-switch-confirm')).not.toBeInTheDocument(),
    )
    expect(useProjectStore.getState().project?.id).toBe('proj_1')
  })
})

describe('#63 多窗口并发写冲突对话框', () => {
  function conflictApi(): TimelineApi {
    return {
      listProjects: vi.fn(async () => [{ id: 'proj_1', title: '测试工程' }]),
      getProject: vi.fn(async () => ({
        ...useProjectStore.getState().project!,
        title: '远端标题',
      })),
      updateProject: vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
        ...useProjectStore.getState().project!,
        ...payload,
        revision: 4,
      })),
    } as unknown as TimelineApi
  }

  function seedConflict() {
    seedProject()
    useProjectStore.setState({
      dirty: true,
      revision: 1,
      conflict: {
        currentRevision: 3,
        updatedAt: '2026-11-01T06:00:00+08:00',
        localRevision: 1,
      },
    })
  }

  it('冲突时显示对话框；「保留本地改动」仅清标记并保留 dirty 与本地内容', async () => {
    seedConflict()
    render(<AudioTimelinePanel api={conflictApi()} />)

    const dialog = await screen.findByTestId('timeline-conflict-dialog')
    expect(dialog).toHaveTextContent('服务端版本为 3')

    fireEvent.click(screen.getByRole('button', { name: '保留本地改动' }))
    await waitFor(() =>
      expect(screen.queryByTestId('timeline-conflict-dialog')).not.toBeInTheDocument(),
    )
    expect(useProjectStore.getState().dirty).toBe(true)
    expect(useProjectStore.getState().project?.id).toBe('proj_1')
  })

  it('「强制覆盖」按远端 revision 重发并关闭对话框', async () => {
    seedConflict()
    const api = conflictApi()
    render(<AudioTimelinePanel api={api} />)
    await screen.findByTestId('timeline-conflict-dialog')

    fireEvent.click(screen.getByRole('button', { name: '强制覆盖' }))

    await waitFor(() =>
      expect(screen.queryByTestId('timeline-conflict-dialog')).not.toBeInTheDocument(),
    )
    const updateProject = api.updateProject as unknown as { mock: { calls: unknown[][] } }
    expect(updateProject.mock.calls[0][2]).toEqual({ ifMatch: 3 })
    expect(useProjectStore.getState().dirty).toBe(false)
    expect(useProjectStore.getState().revision).toBe(4)
  })

  it('「重新加载远端」需二次确认，确认后采用远端内容并清 dirty', async () => {
    seedConflict()
    render(<AudioTimelinePanel api={conflictApi()} />)
    await screen.findByTestId('timeline-conflict-dialog')

    // GN-004 B3：第一次点击只进入确认态，不得丢弃本地修改
    fireEvent.click(screen.getByRole('button', { name: '重新加载远端' }))
    expect(useProjectStore.getState().dirty).toBe(true)
    expect(useProjectStore.getState().project?.title).not.toBe('远端标题')

    fireEvent.click(screen.getByRole('button', { name: '确认丢弃本地修改并加载？' }))

    await waitFor(() => expect(useProjectStore.getState().project?.title).toBe('远端标题'))
    expect(useProjectStore.getState().dirty).toBe(false)
    expect(useProjectStore.getState().conflict).toBeNull()
  })
})

describe('#41 时间线撤销入口', () => {
  function fakeApi(): TimelineApi {
    return {
      updateProject: vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
        ...useProjectStore.getState().project!,
        ...payload,
        updated_at: '2026-11-01T03:00:00+08:00',
      })),
    } as unknown as TimelineApi
  }

  it('删除片段后「撤销」按钮可用，点击可恢复片段', async () => {
    seedProject()
    useProjectStore.setState({ selection: { trackId: 'track_audio_1', clipId: 'clip_1' } })
    const api = fakeApi()
    render(<TimelineEditor api={api} />)

    expect(screen.getByRole('button', { name: '撤销时间线操作' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '删除片段' }))
    expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(0)
    const undoButton = screen.getByRole('button', { name: '撤销时间线操作' })
    expect(undoButton).toBeEnabled()

    fireEvent.click(undoButton)
    await waitFor(() =>
      expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(1),
    )
  })
})
