import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ProjectConflictError,
  isProjectConflictError,
  timelineApi,
} from '@/features/timeline/api'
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
    uploadAsset: vi.fn(async () => ({
      asset: { ...asset, id: 'asset_2', filename: 'take.webm' },
      revision: null,
    })),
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
    const uploadAsset = vi.fn(async () => ({ asset: uploaded, revision: 4 }))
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
    // #63/B1：上传响应带 revision=4 → 紧接着的 PUT 必须用新令牌，不得用上传前的 1
    const options = updateProject.mock.calls[0] as unknown as [string, ProjectUpdatePayload, { ifMatch?: number }]
    expect(options[2]).toEqual({ ifMatch: 4 })
  })

  it('importSong 登记到谱面轨（无谱面轨时自动创建）', async () => {
    const uploaded: TimelineAsset = { ...asset, id: 'asset_song', filename: 'final.wav', duration: 12 }
    const uploadAsset = vi.fn(async () => ({ asset: uploaded, revision: 4 }))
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

describe('#40 保存串行化与响应版本比对', () => {
  it('在飞期间的新改动不会被旧响应覆盖，最终仍落盘', async () => {
    const gate: { release?: (value: unknown) => void } = {}
    const updateProject = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            gate.release = resolve
          }),
      )
      .mockImplementation(async (_id: string, payload: ProjectUpdatePayload) => ({
        ...fixtureProject(),
        ...payload,
        updated_at: '2026-11-01T02:00:00+08:00',
      }))
    const api = makeApi({ updateProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true })

    const first = useProjectStore.getState().saveProject(api)
    // 在飞期间用户又改了增益
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.25 })
    const second = useProjectStore.getState().saveProject(api)

    // 旧快照（gain=1）后到：不得回退本地，也不得把 dirty 清掉
    gate.release?.({ ...fixtureProject(), updated_at: '2026-11-01T01:00:00+08:00' })
    await Promise.all([first, second])

    const state = useProjectStore.getState()
    expect(state.project?.tracks[0].clips[0].gain).toBe(0.25)
    expect(state.dirty).toBe(false)
    expect(updateProject).toHaveBeenCalledTimes(2)
    // 第二轮把最新状态写回服务端
    expect(updateProject.mock.calls[1][1].tracks[0].clips[0].gain).toBe(0.25)
  })

  it('保存失败时保留 dirty 并给可读错误，不无限重试', async () => {
    const updateProject = vi.fn(async () => {
      throw new Error('网络中断')
    })
    const api = makeApi({ updateProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true })
    await useProjectStore.getState().saveProject(api)

    expect(useProjectStore.getState().dirty).toBe(true)
    expect(useProjectStore.getState().saving).toBe(false)
    expect(useProjectStore.getState().error).toContain('网络中断')
    expect(updateProject).toHaveBeenCalledTimes(1)
  })
})

describe('#41 结构操作撤销栈', () => {
  it('删除片段后可撤销并回写服务端', async () => {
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
    expect(useProjectStore.getState().undoStack).toHaveLength(1)

    await useProjectStore.getState().undo(api)
    expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(1)
    expect(useProjectStore.getState().undoStack).toHaveLength(0)
    expect(updateProject).toHaveBeenCalledTimes(2)
    expect(updateProject.mock.calls[1][1].tracks[0].clips).toHaveLength(1)
  })

  it('切割与删除轨道均可撤销；空栈时 undo 是空操作', async () => {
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
    expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(2)
    await useProjectStore.getState().undo(api)
    expect(useProjectStore.getState().project?.tracks[0].clips).toHaveLength(1)

    useProjectStore.getState().removeTrack('track_audio_1')
    expect(useProjectStore.getState().project?.tracks).toHaveLength(0)
    await useProjectStore.getState().undo(api)
    expect(useProjectStore.getState().project?.tracks).toHaveLength(1)

    const callsBefore = updateProject.mock.calls.length
    await useProjectStore.getState().undo(api)
    expect(updateProject.mock.calls.length).toBe(callsBefore)
  })
})

describe('#42 切换工程与未保存修改保护', () => {
  it('dirty 时切工程先挂起，取消则留在原工程', async () => {
    const getProject = vi.fn(async (id: string) => ({ ...fixtureProject(), id, title: '工程B' }))
    const api = makeApi({ getProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true })

    await useProjectStore.getState().requestOpenProject('proj_2', api)
    expect(getProject).not.toHaveBeenCalled()
    expect(useProjectStore.getState().pendingOpenId).toBe('proj_2')
    expect(useProjectStore.getState().project?.id).toBe('proj_1')

    await useProjectStore.getState().resolvePendingOpen('cancel', api)
    expect(useProjectStore.getState().pendingOpenId).toBeNull()
    expect(useProjectStore.getState().project?.id).toBe('proj_1')
  })

  it('选择「放弃修改并切换」才真正加载新工程', async () => {
    const getProject = vi.fn(async (id: string) => ({ ...fixtureProject(), id, title: '工程B' }))
    const api = makeApi({ getProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true })
    await useProjectStore.getState().requestOpenProject('proj_2', api)
    await useProjectStore.getState().resolvePendingOpen('discard', api)

    expect(getProject).toHaveBeenCalledWith('proj_2')
    expect(useProjectStore.getState().project?.id).toBe('proj_2')
    expect(useProjectStore.getState().dirty).toBe(false)
  })

  it('选择「保存并切换」先 PUT 再加载', async () => {
    const getProject = vi.fn(async (id: string) => ({ ...fixtureProject(), id }))
    const updateProject = vi.fn(async (_id: string, payload: ProjectUpdatePayload) => ({
      ...fixtureProject(),
      ...payload,
    }))
    const api = makeApi({ getProject, updateProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true })
    await useProjectStore.getState().requestOpenProject('proj_2', api)
    await useProjectStore.getState().resolvePendingOpen('save', api)

    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(getProject).toHaveBeenCalledWith('proj_2')
    expect(useProjectStore.getState().project?.id).toBe('proj_2')
  })

  it('未 dirty 时直接切换，不弹确认', async () => {
    const getProject = vi.fn(async (id: string) => ({ ...fixtureProject(), id }))
    const api = makeApi({ getProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: false })
    await useProjectStore.getState().requestOpenProject('proj_2', api)

    expect(useProjectStore.getState().pendingOpenId).toBeNull()
    expect(useProjectStore.getState().project?.id).toBe('proj_2')
  })
})

describe('#63 多窗口并发写保护：412 冲突裁决', () => {
  function conflictError(currentRevision = 2, updatedAt = '2026-11-01T05:00:00+08:00') {
    return new ProjectConflictError({ currentRevision, updatedAt })
  }

  /** mock 调用的第 3 个实参（ProjectUpdateOptions） */
  function callOptions(fn: unknown, index = 0): unknown {
    const mock = fn as { mock: { calls: unknown[][] } }
    return mock.mock.calls[index]?.[2]
  }

  it('412 后 dirty 仍为 true、本地工程未被覆盖，并登记冲突', async () => {
    const updateProject = vi.fn(async () => {
      throw conflictError(2)
    })
    const api = makeApi({ updateProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true, revision: 1 })
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.5 })
    await useProjectStore.getState().saveProject(api)

    const state = useProjectStore.getState()
    expect(updateProject).toHaveBeenCalledTimes(1)
    expect(callOptions(updateProject)).toEqual({ ifMatch: 1 })
    expect(state.dirty).toBe(true)
    expect(state.saving).toBe(false)
    expect(state.project?.tracks[0].clips[0].gain).toBe(0.5)
    expect(state.conflict).toMatchObject({ currentRevision: 2, localRevision: 1 })
    expect(state.error).toBeNull()
  })

  it('「强制覆盖」用远端 revision 重发本地内容并清 dirty', async () => {
    const updateProject = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw conflictError(4)
      })
      .mockImplementationOnce(async (_id: string, payload: ProjectUpdatePayload) => ({
        ...fixtureProject(),
        ...payload,
        revision: 5,
      }))
    const api = makeApi({ updateProject })

    useProjectStore.setState({ project: fixtureProject(), dirty: true, revision: 1 })
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.25 })
    await useProjectStore.getState().saveProject(api)
    expect(useProjectStore.getState().conflict?.currentRevision).toBe(4)

    await useProjectStore.getState().resolveConflict('overwrite', api)

    expect(updateProject).toHaveBeenCalledTimes(2)
    expect(callOptions(updateProject, 1)).toEqual({ ifMatch: 4 })
    expect(updateProject.mock.calls[1][1].tracks[0].clips[0].gain).toBe(0.25)

    const state = useProjectStore.getState()
    expect(state.conflict).toBeNull()
    expect(state.dirty).toBe(false)
    expect(state.revision).toBe(5)
  })

  it('「重新加载远端」采用远端内容并丢弃本地改动', async () => {
    const remote = { ...fixtureProject(), title: '远端标题', revision: 7 }
    const getProject = vi.fn(async () => remote)
    const api = makeApi({ getProject })

    useProjectStore.setState({
      project: fixtureProject(),
      dirty: true,
      revision: 1,
      conflict: { currentRevision: 7, updatedAt: null, localRevision: 1 },
    })
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.3 })

    await useProjectStore.getState().resolveConflict('reload', api)

    const state = useProjectStore.getState()
    expect(getProject).toHaveBeenCalledWith('proj_1')
    expect(state.project?.title).toBe('远端标题')
    expect(state.project?.tracks[0].clips[0].gain).toBe(1)
    expect(state.dirty).toBe(false)
    expect(state.conflict).toBeNull()
    expect(state.revision).toBe(7)
  })

  it('「取消」仅清冲突标记，保留本地改动与 dirty', async () => {
    useProjectStore.setState({
      project: fixtureProject(),
      dirty: true,
      revision: 1,
      conflict: { currentRevision: 3, updatedAt: null, localRevision: 1 },
    })
    useProjectStore.getState().updateClip('track_audio_1', 'clip_1', { gain: 0.4 })

    await useProjectStore.getState().resolveConflict('cancel', makeApi())

    const state = useProjectStore.getState()
    expect(state.conflict).toBeNull()
    expect(state.dirty).toBe(true)
    expect(state.project?.tracks[0].clips[0].gain).toBe(0.4)
  })
})

describe('#63 timelineApi 条件请求（If-Match / 412 映射）', () => {
  const payload: ProjectUpdatePayload = {
    title: '测试工程',
    sample_rate: 44100,
    tracks: [],
    assets: [],
  }

  function fakeResponse(body: unknown, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(body),
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.stubEnv('VITE_MOCK', '1')
  })

  it('PUT 带 If-Match: "<revision>"', async () => {
    vi.stubEnv('VITE_MOCK', '0')
    const fetchMock = vi.fn(async () =>
      fakeResponse({
        status: 'success',
        project: {
          id: 'proj_1',
          title: '测试工程',
          sample_rate: 44100,
          created_at: '2026-11-01T00:00:00+08:00',
          updated_at: '2026-11-01T06:00:00+08:00',
          revision: 4,
          tracks: [],
          assets: [],
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const project = await timelineApi.updateProject('proj_1', payload, { ifMatch: 3 })

    const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit
    const headers = init.headers as Record<string, string>
    expect(headers['If-Match']).toBe('"3"')
    expect((project as { revision?: number }).revision).toBe(4)
  })

  it('412 映射为结构化冲突（current_revision / updated_at）', async () => {
    vi.stubEnv('VITE_MOCK', '0')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        fakeResponse(
          {
            detail: {
              code: 'PROJECT_CONFLICT',
              current_revision: 4,
              updated_at: '2026-11-01T06:00:00+08:00',
            },
          },
          412,
        ),
      ),
    )

    const error = await timelineApi
      .updateProject('proj_1', payload, { ifMatch: 2 })
      .catch((value: unknown) => value)

    expect(isProjectConflictError(error)).toBe(true)
    expect(error).toMatchObject({
      currentRevision: 4,
      updatedAt: '2026-11-01T06:00:00+08:00',
    })
    expect((error as Error).message).toContain('其他窗口')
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
