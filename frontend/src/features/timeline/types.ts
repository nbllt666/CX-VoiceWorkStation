/**
 * 音频工程契约 DTO（与 contracts/audio-project.schema.json 1.0.0 对齐）。
 *
 * 注意：共享 `src/api/types.ts` 中的工程 DTO 仍是 T5 草案（name/kind/duration），
 * 与 T10 后端冻结契约不一致；本模块自带对齐版本，避免改动共享文件。
 */

export type TimelineTrackType = 'audio' | 'score'

/** 素材：受控目录内音频文件登记（path 为项目内相对路径） */
export interface TimelineAsset {
  id: string
  filename: string
  path: string
  duration: number
  sample_rate: number
  channels: number
}

/** 片段：素材 [trim_in, trim_out) 放到时间线 start 处 */
export interface TimelineClip {
  id: string
  asset_id: string
  start: number
  trim_in: number
  trim_out: number
  gain: number
  fade_in: number
  fade_out: number
}

export interface TimelineTrack {
  id: string
  name: string
  type: TimelineTrackType
  muted: boolean
  solo: boolean
  gain: number
  clips: TimelineClip[]
}

export interface AudioProject {
  id: string
  title: string
  sample_rate: number
  created_at: string
  updated_at: string
  tracks: TimelineTrack[]
  assets: TimelineAsset[]
  /** 乐观并发令牌（契约 1.1.0）；缺省视为 1（兼容旧工程） */
  revision?: number
}

/** GET /api/projects 摘要项 */
export interface ProjectSummary {
  id: string
  title: string
  sample_rate?: number
  created_at?: string
  updated_at?: string
  track_count?: number
  asset_count?: number
}

export interface ProjectListEnvelope {
  status?: string
  projects: ProjectSummary[]
}

export interface ProjectEnvelope {
  status?: string
  project: AudioProject
}

export interface AssetUploadEnvelope {
  status?: string
  asset: TimelineAsset
  audio_url?: string
  /** 写入后的工程 revision（#63）：服务端已 +1，客户端据此更新 If-Match */
  revision?: number
}

/** POST /api/projects/{id}/mixdown 的 202 响应 */
export interface MixdownAccepted {
  status: string
  task_id: string
}

/** GET /api/projects/{id}/mixdown/{task_id} 的原始任务态 */
export interface MixdownTask {
  task_id: string
  status: 'pending' | 'running' | 'completed' | 'failed' | string
  stage?: string
  /** 0–1 */
  progress?: number
  error?: string | null
  audio_url?: string | null
  duration?: number | null
  clip_count?: number | null
  filename?: string
  created_at?: string
  finished_at?: string | null
}

export interface WaveformPeaks {
  peaks: number[]
  duration?: number
  cached?: boolean
}

/** PUT /api/projects/{id} 允许的载荷字段（id/created_at/updated_at 只读） */
export interface ProjectUpdatePayload {
  title: string
  sample_rate: number
  tracks: TimelineTrack[]
  assets: TimelineAsset[]
}

/** 当前选中片段 */
export interface SelectedClipRef {
  trackId: string
  clipId: string
}

/** 混音面板视图状态 */
export interface MixdownViewState {
  taskId: string
  status: MixdownTask['status']
  stage?: string
  progress: number
  error: string | null
  audioUrl: string | null
}

/** 片段可编辑字段（id/asset_id 不可变） */
export type ClipPatch = Partial<Pick<TimelineClip, 'start' | 'trim_in' | 'trim_out' | 'gain' | 'fade_in' | 'fade_out'>>
