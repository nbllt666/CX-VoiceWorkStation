/**
 * 音频工程 Zustand store（时间线编辑状态 + 服务端持久化）。
 *
 * 约定：
 * - 所有剪辑修改先做本地乐观更新（dirty=true），再显式 `saveProject` 发 PUT；
 * - 拖动过程只改本地，pointerup 时保存，避免每个 pointermove 都打服务端；
 * - API 通过参数注入（默认 timelineApi），便于单测替换为 fake；
 * - 并发写保护（契约 1.1.0）：保存带 `If-Match: "<revision>"`；服务端 412 时
 *   不清 dirty、不覆盖本地 project，只登记 `conflict`，由用户经
 *   `resolveConflict('reload'|'overwrite'|'cancel')` 裁决。
 */
import { create } from 'zustand'
import { isProjectConflictError, projectRevision, timelineApi } from './api'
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
  /** 当前已知的服务端 revision（PUT 的 If-Match 依据；缺省 1） */
  revision: number
  /** 服务端 412 冲突信息；null 表示无冲突（本地改动与 dirty 保留） */
  conflict: ProjectWriteConflict | null
  /** 结构操作撤销栈（仅覆盖切割/删除片段/删除轨道，不含重做） */
  undoStack: UndoTimelineSnapshot[]
  /** 有未保存修改时被挂起的「切换工程」目标 id */
  pendingOpenId: string | null

  loadProjects: (api?: TimelineApi) => Promise<void>
  openProject: (projectId: string, api?: TimelineApi) => Promise<void>
  /** 切换工程入口：dirty 时挂起并等待确认，不静默丢弃修改 */
  requestOpenProject: (projectId: string, api?: TimelineApi) => Promise<void>
  /** 处理挂起的切换：save=先保存再切 / discard=放弃修改 / cancel=取消 */
  resolvePendingOpen: (mode: OpenPendingMode, api?: TimelineApi) => Promise<void>
  /** 处理 412 冲突：reload=拉远端 / overwrite=强制覆盖 / cancel=仅清标记 */
  resolveConflict: (mode: ConflictResolutionMode, api?: TimelineApi) => Promise<void>
  createProject: (title: string, api?: TimelineApi) => Promise<void>
  saveProject: (api?: TimelineApi) => Promise<void>
  /** 撤销最近一次结构操作（切割/删除片段/删除轨道），恢复后立即落盘 */
  undo: (api?: TimelineApi) => Promise<void>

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

export type OpenPendingMode = 'save' | 'discard' | 'cancel'

/** 412 冲突裁决动作（reload=丢弃本地拉远端 / overwrite=强制覆盖 / cancel=仅清标记） */
export type ConflictResolutionMode = 'reload' | 'overwrite' | 'cancel'

/**
 * 保存被服务端以 412 拒绝时保留的冲突信息。
 *
 * - `currentRevision`：服务端当前 revision（「强制覆盖」时作为新的 If-Match）；
 * - `localRevision`：本次被拒绝的本地基准 revision（诊断用）。
 */
export interface ProjectWriteConflict {
  currentRevision: number
  updatedAt: string | null
  localRevision: number
}

/** 撤销栈深度上限（结构操作代价高、误触风险有限，不做无限栈） */
export const MAX_UNDO_DEPTH = 10

/**
 * 一次可撤销的结构快照。
 *
 * `tracks` 以**引用**保存：`model.ts` 的所有剪辑函数都是不可变更新（返回新数组/新对象），
 * 因此旧引用天然冻结。若将来 model 层改成原地修改，这里必须改为深拷贝。
 */
export interface UndoTimelineSnapshot {
  label: string
  tracks: TimelineTrack[]
  selection: SelectedClipRef | null
  playhead: number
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
  revision: number
  conflict: ProjectWriteConflict | null
  undoStack: UndoTimelineSnapshot[]
  pendingOpenId: string | null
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
    revision: 1,
    conflict: null,
    undoStack: [],
    pendingOpenId: null,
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

export const useProjectStore = create<TimelineStoreState>((set, get) => {
  /** 单飞保存锁：同一时刻只允许一次 PUT 在飞（并发 PUT 会互相覆盖本地状态） */
  let saveLoop: Promise<void> | null = null
  /** 在飞期间又收到保存请求 → 本轮结束后按最新状态再存一次（合并） */
  let savePending = false

  /** 结构操作前把当前 tracks/selection/playhead 压入撤销栈 */
  const pushUndo = (label: string) => {
    const state = get()
    if (!state.project) return
    const entry: UndoTimelineSnapshot = {
      label,
      tracks: state.project.tracks,
      selection: state.selection,
      playhead: state.playhead,
    }
    set({ undoStack: [...state.undoStack, entry].slice(-MAX_UNDO_DEPTH) })
  }

  /**
   * 单次 PUT。请求前记录工程引用 `requestProject` 与基准 revision，响应落地时比对：
   * - 本地仍是同一引用 → 无新改动，采用服务端快照并清 dirty；
   * - 本地已换引用（在飞期间又改过）→ 不回退本地内容、不清 dirty，只同步 `updated_at`；
   * - 412 → 不清 dirty、不覆盖本地 project，仅登记 `conflict` 交给用户裁决。
   */
  const persistOnce = async (api: TimelineApi): Promise<boolean> => {
    const project = get().project
    if (!project) return false
    const requestProject = project
    const requestRevision = get().revision
    set({ saving: true, error: null })
    try {
      const updated = await api.updateProject(
        requestProject.id,
        buildProjectPutPayload(requestProject),
        { ifMatch: requestRevision },
      )
      const updatedRevision = projectRevision(updated)
      set((state) => {
        const current = state.project
        if (!current || current.id !== requestProject.id) {
          return { saving: false, revision: updatedRevision }
        }
        if (current !== requestProject) {
          return {
            project: { ...current, updated_at: updated.updated_at ?? current.updated_at },
            saving: false,
            revision: updatedRevision,
            conflict: null,
          }
        }
        return {
          project: updated,
          projects: state.projects.map((item) =>
            item.id === updated.id ? deriveProjectSummary(updated) : item,
          ),
          saving: false,
          revision: updatedRevision,
          conflict: null,
          dirty: false,
        }
      })
      return true
    } catch (cause) {
      if (isProjectConflictError(cause)) {
        // 冲突：本地改动与 dirty 全部保留，不发 error 横幅（由冲突对话框承载）
        set({
          saving: false,
          error: null,
          conflict: {
            currentRevision: cause.currentRevision,
            updatedAt: cause.updatedAt,
            localRevision: requestRevision,
          },
        })
        return false
      }
      set({ saving: false, error: errorMessage(cause, '工程保存失败') })
      return false
    }
  }

  return {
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
          revision: projectRevision(project),
          conflict: null,
          selection: null,
          playhead: 0,
          dirty: false,
          mixdown: null,
          loading: false,
          undoStack: [],
          pendingOpenId: null,
        })
      } catch (cause) {
        set({ loading: false, error: errorMessage(cause, '工程加载失败') })
      }
    },

    requestOpenProject: async (projectId, api = timelineApi) => {
      const state = get()
      if (!state.project || state.project.id === projectId || !state.dirty) {
        await get().openProject(projectId, api)
        return
      }
      // 有未保存修改：挂起切换，由 UI 确认（保存并切换 / 放弃修改 / 取消）
      set({ pendingOpenId: projectId, error: null })
    },

    resolvePendingOpen: async (mode, api = timelineApi) => {
      const target = get().pendingOpenId
      set({ pendingOpenId: null })
      if (!target || mode === 'cancel') return
      if (mode === 'save') {
        await get().saveProject(api)
        if (get().dirty) {
          set({ error: '工程保存失败，已取消切换' })
          return
        }
      }
      await get().openProject(target, api)
    },

    resolveConflict: async (mode, api = timelineApi) => {
      const state = get()
      const conflict = state.conflict
      const project = state.project
      if (!conflict || !project) return

      if (mode === 'cancel') {
        // 仅清冲突标记：保留本地改动与 dirty，用户可稍后再处理
        set({ conflict: null })
        return
      }

      if (mode === 'reload') {
        // 丢弃本地改动，采用远端最新（撤销栈随之失效）
        set({ loading: true, error: null, conflict: null })
        try {
          const remote = await api.getProject(project.id)
          set({
            project: remote,
            revision: projectRevision(remote),
            selection: null,
            dirty: false,
            loading: false,
            undoStack: [],
            conflict: null,
          })
        } catch (cause) {
          set({
            loading: false,
            error: errorMessage(cause, '工程重新加载失败'),
            conflict,
          })
        }
        return
      }

      // overwrite：以服务端当前 revision 为基准重发本地内容（强制覆盖）
      set({ revision: conflict.currentRevision, conflict: null, error: null })
      await get().saveProject(api)
    },

    createProject: async (title, api = timelineApi) => {
      const cleanTitle = title.trim() || '未命名工程'
      set({ loading: true, error: null })
      try {
        const project = await api.createProject({ title: cleanTitle })
        set((state) => ({
          project,
          revision: projectRevision(project),
          conflict: null,
          projects: [deriveProjectSummary(project), ...state.projects.filter((item) => item.id !== project.id)],
          selection: null,
          playhead: 0,
          dirty: false,
          mixdown: null,
          loading: false,
          undoStack: [],
          pendingOpenId: null,
        }))
      } catch (cause) {
        set({ loading: false, error: errorMessage(cause, '新建工程失败') })
      }
    },

    saveProject: async (api = timelineApi) => {
      // 已有保存在飞：登记合并请求并等待同一轮结算，返回后最新状态已落盘
      if (saveLoop) {
        savePending = true
        return saveLoop
      }
      saveLoop = (async () => {
        try {
          let rounds = 0
          do {
            savePending = false
            const ok = await persistOnce(api)
            rounds += 1
            // 保存失败不续跑：避免「失败 → 仍 dirty → 无限重试」，保留 dirty 让用户手动重试
            if (!ok || rounds >= 4) return
            if (get().dirty) savePending = true
          } while (savePending)
        } finally {
          savePending = false
          saveLoop = null
        }
      })()
      return saveLoop
    },

    undo: async (api = timelineApi) => {
      const state = get()
      const entry = state.undoStack[state.undoStack.length - 1]
      const project = state.project
      if (!entry || !project) return
      set({
        undoStack: state.undoStack.slice(0, -1),
        project: { ...project, tracks: entry.tracks },
        selection: entry.selection,
        playhead: entry.playhead,
        dirty: true,
        error: null,
      })
      await get().saveProject(api)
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

    removeTrack: (trackId) => {
      if (!get().project) return
      pushUndo('删除轨道')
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
      })
    },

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
      pushUndo('在播放头切割')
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
      pushUndo('删除片段')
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
      const uploaded = await api.uploadAsset(project.id, { file })
      const asset = uploaded.asset
      const current = get().project ?? project
      const assets = current.assets.some((item) => item.id === asset.id)
        ? current.assets
        : [...current.assets, asset]
      // #63/B1：上传已让服务端 revision +1，先同步本地令牌再发 PUT，避免伪冲突
      const nextRevision = uploaded.revision ?? current.revision ?? get().revision
      set({
        project: { ...current, assets, revision: nextRevision ?? current.revision },
        revision: nextRevision,
      })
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
      const uploaded = await api.uploadAsset(project.id, { songId: clean })
      const asset = uploaded.asset
      const current = get().project ?? project
      const assets = current.assets.some((item) => item.id === asset.id)
        ? current.assets
        : [...current.assets, asset]
      // #63/B1：登记歌曲成品同样已写入并 +1
      const nextRevision = uploaded.revision ?? current.revision ?? get().revision
      set({
        project: { ...current, assets, revision: nextRevision ?? current.revision },
        revision: nextRevision,
      })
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
  }
})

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
