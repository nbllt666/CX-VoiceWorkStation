import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineApi } from '@/features/timeline/api'
import type {
  MixdownTask,
  ProjectUpdatePayload,
  TimelineAsset,
  TimelineClip,
  TimelineTrack,
} from '@/features/timeline/types'
import { pollMixdownTask } from '@/features/timeline/mixdown'
import { useProjectStore, resetTimelineStore } from '@/features/timeline/useProjectStore'

const asset: TimelineAsset = {
  id: 'asset_1',
  filename: 'vox.wav',
  path: 'assets/asset_1.wav',
  duration: 4,
  sample_rate: 44100,
  channels: 2,
}

const clip: TimelineClip = {
  id: 'clip_1',
  asset_id: 'asset_1',
  start: 0,
  trim_in: 0,
  trim_out: 4,
  gain: 1,
  fade_in: 0,
  fade_out: 0,
}

function fixtureTrack(): TimelineTrack {
  return {
    id: 'track_audio_1',
    name: '音频轨 1',
    type: 'audio',
    muted: false,
    solo: false,
    gain: 1,
    clips: [{ ...clip }],
  }
}

function fixtureProject() {
  return {
    id: 'proj_1',
    title: '测试工程',
    sample_rate: 44100,
    created_at: '2026-11-01T00:00:00+08:00',
    updated_at: '2026-11-01T00:00:00+08:00',
    tracks: [fixtureTrack()],
    assets: [{ ...asset }],
  }
}

function makeApi(overrides: Partial<TimelineApi> = {}): TimelineApi {
  return {
    listProjects: vi.fn(async () => []),
    getProject: vi.fn(async () => fixtureProject()),
    createProject: vi.fn(async (input) => ({ ...fixtureProject(), title: input.title })),
    updateProject: vi.fn(async (_id: string, payload) => ({ ...fixtureProject(), ...payload })),
    deleteProject: vi.fn(async () => undefined),
    uploadAsset: vi.fn(async () => ({ ...asset, id: 'asset_2', filename: 'take.webm' })),
    startMixdown: vi.fn(async () => ({ status: 'accepted', task_id: 'mix_1' })),
    getMixdown: vi.fn(async () => ({
      task_id: 'mix_1',
      status: 'completed',
      progress: 1,
      audio_url: '/api/audio-files/projects/proj_1/mixdowns/mix_1.wav',
    })),
    fetchPeaks: vi.fn(async () => ({ peaks: [0.2, 0.6, 0.3], duration: 4 })),
    ...overrides,
  }
}

beforeEach(() => {
  resetTimelineStore()
})

describe('useProjectStore 剪辑状态', () => {
  it('updateClip 做不可变局部更新并标记 dirty', () => {
    const before = fixtureProject()
    useProjectStore.setState({ project: before })
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.5, fade_in: 0.2 })

    const state = useProjectStore.getState()
    expect(state.project?.tracks[0].clips[0]).toMatchObject({ gain: 0.5, fade_in: 0.2 })
    expect(state.dirty).toBe(true)
    expect(before.tracks[0].clips[0].gain).toBe(1)
  })

  it('saveProject 以契约可写字段 PUT，并用服务端结果替换本地工程', async () => {
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
      updated_at: '2026-11-01T01:00:00+08:00',
    }))
    const api = makeApi({ updateProject })

    await useProjectStore.getState().openProject('proj_1', api)
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.75 })
    await useProjectStore.getState().saveProject(api)

    expect(updateProject).toHaveBeenCalledTimes(1)
    const payload = updateProject.mock.calls[0][1]
    expect(Object.keys(payload).sort()).toEqual(['assets', 'sample_rate', 'title', 'tracks'])
    expect(payload.tracks[0].id).toBe('track_audio_1')
    expect(payload.tracks[0].clips[0].gain).toBe(0.75)
    expect(payload.assets[0].id).toBe('asset_1')
    expect(useProjectStore.getState().dirty).toBe(false)
    expect(useProjectStore.getState().saving).toBe(false)
  })

  it('importFile 上传素材后追加资产与片段并保存', async () => {
    const uploaded: TimelineAsset = {
      ...asset,
      id: 'asset_2',
      filename: 'take.webm',
      path: 'assets/asset_2.wav',
      duration: 3,
    }
    const uploadAsset = vi.fn(async () => uploaded)
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
    }))
    const api = makeApi({ uploadAsset, updateProject })

    await useProjectStore.getState().openProject('proj_1', api)
    await useProjectStore.getState().importFile(new File(['voice'], 'take.webm', { type: 'audio/webm' }), undefined, api)

    const state = useProjectStore.getState()
    expect(uploadAsset).toHaveBeenCalledTimes(1)
    expect(state.project?.assets.map((item) => item.id)).toEqual(['asset_1', 'asset_2'])
    expect(state.project?.tracks[0].clips).toHaveLength(2)
    const added = state.project?.tracks[0].clips[1]
    expect(added?.trim_in).toBe(0)
    expect(added?.trim_out).toBe(3)
    expect(updateProject.mock.calls[0][1].assets.map((item) => item.id)).toEqual([
      'asset_1',
      'asset_2',
    ])
  })

  it('importSong 登记到谱面轨（无谱面轨时自动创建）', async () => {
    const uploaded: TimelineAsset = { ...asset, id: 'asset_song', filename: 'final.wav', duration: 12 }
    const uploadAsset = vi.fn(async () => uploaded)
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
    }))
    const api = makeApi({ uploadAsset, updateProject })

    useProjectStore.setState({ project: fixtureProject() })
    await useProjectStore.getState().importSong('song_1', undefined, api)

    const tracks = useProjectStore.getState().project?.tracks ?? []
    expect(tracks).toHaveLength(2)
    expect(tracks[1].type).toBe('score')
    expect(tracks[1].clips[0].asset_id).toBe('asset_song')
  })

  it('splitSelected 在播放头处生成第二段并保存', async () => {
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
    }))
    const api = makeApi({ updateProject })

    useProjectStore.setState({
      project: fixtureProject(),
      selection: { trackId: 'track_audio_1', clipId: 'clip_1' },
      playhead: 2,
    })
    await useProjectStore.getState().splitSelected(api)

    const clips = useProjectStore.getState().project?.tracks[0].clips ?? []
    expect(clips).toHaveLength(2)
    expect(clips[0].trim_out).toBe(2)
    expect(clips[1].start).toBe(2)
    expect(clips[1].trim_in).toBe(2)
    expect(updateProject).toHaveBeenCalledTimes(1)
  })

  it('deleteSelected 移除片段并保存', async () => {
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
    }))
    const api = makeApi({ updateProject })

    useProjectStore.setState({
      project: fixtureProject(),
      selection: { trackId: 'track_audio_1', clipId: 'clip_1' },
    })
    await useProjectStore.getState().deleteSelected(api)

    expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(0)
    expect(useProjectStore.getState().selection).toBeNull()
    expect(updateProject).toHaveBeenCalledTimes(1)
  })
})

describe('混音任务轮询与 store 导出', () => {
  it('轮询到 completed 并回调每次状态', async () => {
    const responses: MixdownTask[] = [
      { task_id: 'mix_1', status: 'pending', progress: 0 },
      { task_id: 'mix_1', status: 'running', progress: 0.4, stage: 'mix' },
      { task_id: 'mix_1', status: 'completed', progress: 1, audio_url: '/mix.wav' },
    ]
    const getMixdown = vi.fn(async () => responses.shift() ?? responses[responses.length - 1])
    const onUpdate = vi.fn()
    const wait = vi.fn(async () => undefined)

    const result = await pollMixdownTask({ getMixdown }, 'proj_1', 'mix_1', {
      intervalMs: 10,
      wait,
      onUpdate,
    })

    expect(getMixdown).toHaveBeenCalledTimes(3)
    expect(wait).toHaveBeenCalledTimes(2)
    expect(onUpdate).toHaveBeenCalledTimes(3)
    expect(result.status).toBe('completed')
  })

  it('任务 failed 抛出服务端错误', async () => {
    await expect(
      pollMixdownTask(
        {
          getMixdown: vi.fn(async () => ({
            task_id: 'mix_1',
            status: 'failed',
            error: 'ffmpeg 渲染失败',
          })),
        },
        'proj_1',
        'mix_1',
        { wait: vi.fn(async () => undefined) },
      ),
    ).rejects.toThrow('ffmpeg 渲染失败')
  })

  it('轮询超时抛出可读错误', async () => {
    await expect(
      pollMixdownTask(
        { getMixdown: vi.fn(async () => ({ task_id: 'mix_1', status: 'running', progress: 0.1 })) },
        'proj_1',
        'mix_1',
        { maxAttempts: 2, wait: vi.fn(async () => undefined) },
      ),
    ).rejects.toThrow('轮询超时')
  })

  it('外部取消立即中断', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      pollMixdownTask(
        { getMixdown: vi.fn(async () => ({ task_id: 'mix_1', status: 'running' })) },
        'proj_1',
        'mix_1',
        { signal: controller.signal, wait: vi.fn(async () => undefined) },
      ),
    ).rejects.toThrow('已取消')
  })

  it('startMixdown 提交后轮询并暴露 audioUrl', async () => {
    const getMixdown = vi.fn(async () => ({
      task_id: 'mix_1',
      status: 'completed',
      progress: 1,
      audio_url: '/api/audio-files/projects/proj_1/mixdowns/mix_1.wav',
    }))
    const api = makeApi({ getMixdown })

    useProjectStore.setState({ project: fixtureProject() })
    await useProjectStore.getState().startMixdown(api)

    const mixdown = useProjectStore.getState().mixdown
    expect(mixdown?.status).toBe('completed')
    expect(mixdown?.audioUrl).toBe('/api/audio-files/projects/proj_1/mixdowns/mix_1.wav')
    expect(mixdown?.progress).toBe(1)
  })

  it('startMixdown 失败时写入 failed 与错误信息', async () => {
    const getMixdown = vi.fn(async () => ({
      task_id: 'mix_1',
      status: 'failed',
      error: '工程没有可混音的有效片段',
    }))
    const api = makeApi({ getMixdown })

    useProjectStore.setState({ project: fixtureProject() })
    await useProjectStore.getState().startMixdown(api)

    expect(useProjectStore.getState().mixdown?.status).toBe('failed')
    expect(useProjectStore.getState().mixdown?.error).toContain('没有可混音')
  })
})
