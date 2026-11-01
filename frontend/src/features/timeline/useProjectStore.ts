/**
 * 音频工程 Zustand store（时间线编辑状态 + 服务端持久化）。
 *
 * 约定：
 * - 所有剪辑修改先做本地乐观更新（dirty=true），再显式 `saveProject` 发 PUT；
 * - 拖动过程只改本地，pointerup 时保存，避免每个 pointermove 都打服务端；
 * - API 通过参数注入（默认 timelineApi），便于单测替换为 fake。
 */
import { create } from 'zustand'
import { timelineApi } from './api'
import type { TimelineApi } from './api'
import { pollMixdownTask, normalizeProgress } from './mixdown'
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  appendClipToTrack,
  buildProjectPutPayload,
  clamp,
  createClipFromAsset,
  deriveProjectSummary,
  findClip,
  nextClipId,
  nextTrackId,
  patchClipInTracks,
  patchTrackInTracks,
  removeClipFromTracks,
  roundSeconds,
  splitClip,
  timelineDuration,
} from './model'
import type {
  AudioProject,
  ClipPatch,
  MixdownTask,
  MixdownViewState,
  ProjectSummary,
  SelectedClipRef,
  TimelineAsset,
  TimelineClip,
  TimelineTrack,
  TimelineTrackType,
} from './types'

export interface TimelineStoreState {
  project: AudioProject | null
  projects: ProjectSummary[]
  selection: SelectedClipRef | null
  zoom: number
  playhead: number
  loading: boolean
  saving: boolean
  uploading: boolean
  dirty: boolean
  error: string | null
  mixdown: MixdownViewState | null

  loadProjects: (api?: TimelineApi) => Promise<void>
  openProject: (projectId: string, api?: TimelineApi) => Promise<void>
  createProject: (title: string, api?: TimelineApi) => Promise<void>
  saveProject: (api?: TimelineApi) => Promise<void>

  selectClip: (ref: SelectedClipRef | null) => void
  setZoom: (zoom: number) => void
  setPlayhead: (seconds: number) => void
  setError: (error: string | null) => void

  updateClip: (trackId: string, clipId: string, patch: ClipPatch) => void
  updateClipAndSave: (trackId: string, clipId: string, patch: ClipPatch, api?: TimelineApi) => Promise<void>
  setTrackPatch: (trackId: string, patch: Partial<Pick<TimelineTrack, 'muted' | 'solo' | 'gain' | 'name'>>) => void
  setTrackPatchAndSave: (
    trackId: string,
    patch: Partial<Pick<TimelineTrack, 'muted' | 'solo' | 'gain' | 'name'>>,
    api?: TimelineApi,
  ) => Promise<void>

  addTrack: (type: TimelineTrackType) => void
  removeTrack: (trackId: string) => void
  addClipFromAsset: (assetId: string, trackId?: string, type?: TimelineTrackType) => void
  splitSelected: (api?: TimelineApi) => Promise<void>
  deleteSelected: (api?: TimelineApi) => Promise<void>

  importFile: (file: File, trackId?: string, api?: TimelineApi) => Promise<void>
  importSong: (songId: string, trackId?: string, api?: TimelineApi) => Promise<void>

  startMixdown: (api?: TimelineApi) => Promise<void>
}

interface TimelineData {
  project: AudioProject | null
  projects: ProjectSummary[]
  selection: SelectedClipRef | null
  zoom: number
  playhead: number
  loading: boolean
  saving: boolean
  uploading: boolean
  dirty: boolean
  error: string | null
  mixdown: MixdownViewState | null
}

export function initialTimelineData(): TimelineData {
  return {
    project: null,
    projects: [],
    selection: null,
    zoom: DEFAULT_ZOOM,
    playhead: 0,
    loading: false,
    saving: false,
    uploading: false,
    dirty: false,
    error: null,
    mixdown: null,
  }
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim() ? cause.message : fallback
}

function trackName(type: TimelineTrackType, tracks: TimelineTrack[]): string {
  const count = tracks.filter((track) => track.type === type).length + 1
  return type === 'audio' ? `音频轨 ${count}` : `谱面轨 ${count}`
}

function createTrack(type: TimelineTrackType, tracks: TimelineTrack[]): TimelineTrack {
  return {
    id: nextTrackId(tracks, type),
    name: trackName(type, tracks),
    type,
    muted: false,
    solo: false,
    gain: 1,
    clips: [],
  }
}

function resolveTrack(
  tracks: TimelineTrack[],
  preferredId: string | undefined,
  type: TimelineTrackType,
  fallbackType: TimelineTrackType,
): { tracks: TimelineTrack[]; track: TimelineTrack } {
  const preferred = preferredId ? tracks.find((track) => track.id === preferredId) : undefined
  if (preferred) return { tracks, track: preferred }
  const sameType = tracks.find((track) => track.type === type)
  if (sameType) return { tracks, track: sameType }
  const fallback = tracks.find((track) => track.type === fallbackType)
  if (fallback) return { tracks, track: fallback }
  const created = createTrack(type, tracks)
  return { tracks: [...tracks, created], track: created }
}

function taskToView(task: MixdownTask): MixdownViewState {
  return {
    taskId: task.task_id,
    status: task.status,
    stage: task.stage,
    progress: normalizeProgress(task.progress),
    error: task.error ?? null,
    audioUrl: task.audio_url ?? null,
  }
}

export const useProjectStore = create<TimelineStoreState>((set, get) => ({
  ...initialTimelineData(),

  loadProjects: async (api = timelineApi) => {
    set({ loading: true, error: null })
    try {
      const projects = await api.listProjects()
      set({ projects, loading: false })
    } catch (cause) {
      set({ loading: false, error: errorMessage(cause, '工程列表加载失败') })
    }
  },

  openProject: async (projectId, api = timelineApi) => {
    set({ loading: true, error: null })
    try {
      const project = await api.getProject(projectId)
      set({
        project,
        selection: null,
        playhead: 0,
        dirty: false,
        mixdown: null,
        loading: false,
      })
    } catch (cause) {
      set({ loading: false, error: errorMessage(cause, '工程加载失败') })
    }
  },

  createProject: async (title, api = timelineApi) => {
    const cleanTitle = title.trim() || '未命名工程'
    set({ loading: true, error: null })
    try {
      const project = await api.createProject({ title: cleanTitle })
      set((state) => ({
        project,
        projects: [deriveProjectSummary(project), ...state.projects.filter((item) => item.id !== project.id)],
        selection: null,
        playhead: 0,
        dirty: false,
        mixdown: null,
        loading: false,
      }))
    } catch (cause) {
      set({ loading: false, error: errorMessage(cause, '新建工程失败') })
    }
  },

  saveProject: async (api = timelineApi) => {
    const project = get().project
    if (!project) return
    set({ saving: true, error: null })
    try {
      const updated = await api.updateProject(project.id, buildProjectPutPayload(project))
      set((state) => ({
        project: updated,
        projects: state.projects.map((item) =>
          item.id === updated.id ? deriveProjectSummary(updated) : item,
        ),
        saving: false,
        dirty: false,
      }))
    } catch (cause) {
      set({ saving: false, error: errorMessage(cause, '工程保存失败') })
    }
  },

  selectClip: (selection) => set({ selection }),
  setZoom: (zoom) => set({ zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM) }),
  setPlayhead: (seconds) => {
    const project = get().project
    const total = project ? timelineDuration(project.tracks) : 0
    set({ playhead: roundSeconds(clamp(seconds, 0, Math.max(total, 0))) })
  },
  setError: (error) => set({ error }),

  updateClip: (trackId, clipId, patch) =>
    set((state) => {
      if (!state.project) return state
      return {
        project: { ...state.project, tracks: patchClipInTracks(state.project.tracks, trackId, clipId, patch) },
        dirty: true,
      }
    }),

  updateClipAndSave: async (trackId, clipId, patch, api = timelineApi) => {
    get().updateClip(trackId, clipId, patch)
    await get().saveProject(api)
  },

  setTrackPatch: (trackId, patch) =>
    set((state) => {
      if (!state.project) return state
      return {
        project: { ...state.project, tracks: patchTrackInTracks(state.project.tracks, trackId, patch) },
        dirty: true,
      }
    }),

  setTrackPatchAndSave: async (trackId, patch, api = timelineApi) => {
    get().setTrackPatch(trackId, patch)
    await get().saveProject(api)
  },

  addTrack: (type) =>
    set((state) => {
      if (!state.project) return state
      const track = createTrack(type, state.project.tracks)
      return {
        project: { ...state.project, tracks: [...state.project.tracks, track] },
        dirty: true,
      }
    }),

  removeTrack: (trackId) =>
    set((state) => {
      if (!state.project) return state
      return {
        project: {
          ...state.project,
          tracks: state.project.tracks.filter((track) => track.id !== trackId),
        },
        selection:
          state.selection && state.selection.trackId === trackId ? null : state.selection,
        dirty: true,
      }
    }),

  addClipFromAsset: (assetId, trackId, type = 'audio') =>
    set((state) => {
      const project = state.project
      if (!project) return state
      const asset = project.assets.find((item) => item.id === assetId)
      if (!asset) return { error: '素材不存在' }
      const preferredType: TimelineTrackType =
        project.tracks.find((track) => track.id === trackId)?.type ?? type
      const resolved = resolveTrack(project.tracks, trackId, preferredType, type)
      const clip = createClipFromAsset(
        asset,
        state.playhead,
        nextClipId(resolved.tracks),
        resolved.track.gain,
      )
      return {
        project: {
          ...project,
          tracks: appendClipToTrack(resolved.tracks, resolved.track.id, clip),
        },
        selection: { trackId: resolved.track.id, clipId: clip.id },
        dirty: true,
      }
    }),

  splitSelected: async (api = timelineApi) => {
    const state = get()
    const project = state.project
    const selection = state.selection
    if (!project || !selection) return
    const found = findClip(project, selection)
    if (!found) return
    const parts = splitClip(found.clip, state.playhead, nextClipId(project.tracks))
    if (!parts) {
      set({ error: '播放头需位于片段内部（距边缘至少 0.05s）' })
      return
    }
    const [left, right] = parts
    let tracks = patchClipInTracks(project.tracks, selection.trackId, selection.clipId, {
      trim_out: left.trim_out,
    })
    tracks = appendClipToTrack(tracks, selection.trackId, right)
    set({
      project: { ...project, tracks },
      selection: { trackId: selection.trackId, clipId: right.id },
      dirty: true,
      error: null,
    })
    await get().saveProject(api)
  },

  deleteSelected: async (api = timelineApi) => {
    const state = get()
    const project = state.project
    const selection = state.selection
    if (!project || !selection) return
    set({
      project: {
        ...project,
        tracks: removeClipFromTracks(project.tracks, selection.trackId, selection.clipId),
      },
      selection: null,
      dirty: true,
      error: null,
    })
    await get().saveProject(api)
  },

  importFile: async (file, trackId, api = timelineApi) => {
    const project = get().project
    if (!project) {
      set({ error: '请先选择或新建工程' })
      return
    }
    set({ uploading: true, error: null })
    try {
      const asset = await api.uploadAsset(project.id, { file })
      const current = get().project ?? project
      const assets = current.assets.some((item) => item.id === asset.id)
        ? current.assets
        : [...current.assets, asset]
      set({ project: { ...current, assets } })
      get().addClipFromAsset(asset.id, trackId, 'audio')
      await get().saveProject(api)
    } catch (cause) {
      set({ error: errorMessage(cause, '素材上传失败') })
    } finally {
      set({ uploading: false })
    }
  },

  importSong: async (songId, trackId, api = timelineApi) => {
    const project = get().project
    if (!project) {
      set({ error: '请先选择或新建工程' })
      return
    }
    const clean = songId.trim()
    if (!clean) {
      set({ error: '请填写歌曲 id' })
      return
    }
    set({ uploading: true, error: null })
    try {
      const asset = await api.uploadAsset(project.id, { songId: clean })
      const current = get().project ?? project
      const assets = current.assets.some((item) => item.id === asset.id)
        ? current.assets
        : [...current.assets, asset]
      set({ project: { ...current, assets } })
      const scoreTrack = trackId ?? current.tracks.find((track) => track.type === 'score')?.id
      get().addClipFromAsset(asset.id, scoreTrack, 'score')
      await get().saveProject(api)
    } catch (cause) {
      set({ error: errorMessage(cause, '歌曲成品登记失败') })
    } finally {
      set({ uploading: false })
    }
  },

  startMixdown: async (api = timelineApi) => {
    const project = get().project
    if (!project) {
      set({ error: '请先选择或新建工程' })
      return
    }
    if (get().dirty) {
      await get().saveProject(api)
      if (get().dirty) {
        set({ error: '工程保存失败，已取消混音导出' })
        return
      }
    }
    set({
      error: null,
      mixdown: { taskId: '', status: 'pending', progress: 0, error: null, audioUrl: null },
    })
    try {
      const accepted = await api.startMixdown(project.id)
      set({
        mixdown: { taskId: accepted.task_id, status: 'pending', progress: 0, error: null, audioUrl: null },
      })
      const task = await pollMixdownTask(api, project.id, accepted.task_id, {
        onUpdate: (current) => set({ mixdown: taskToView(current) }),
      })
      set({ mixdown: taskToView(task) })
    } catch (cause) {
      const message = errorMessage(cause, '混音导出失败')
      set((state) => ({
        error: message,
        mixdown: state.mixdown
          ? { ...state.mixdown, status: 'failed', error: message }
          : { taskId: '', status: 'failed', progress: 0, error: message, audioUrl: null },
      }))
    }
  },
}))

/** 测试/切换工程时重置 store 数据（保留 actions） */
export function resetTimelineStore(): void {
  useProjectStore.setState(initialTimelineData())
}

/** 选择器辅助：当前选中片段与素材（组件用） */
export function selectActiveClip(state: TimelineStoreState): {
  track: TimelineTrack
  clip: TimelineClip
  asset: TimelineAsset | null
} | null {
  if (!state.project || !state.selection) return null
  const found = findClip(state.project, state.selection)
  if (!found) return null
  const asset = state.project.assets.find((item) => item.id === found.clip.asset_id) ?? null
  return { ...found, asset }
}
