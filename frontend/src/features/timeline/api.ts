/**
 * 音频工程 API 封装（契约对齐版）。
 *
 * 端点（T10 后端）：
 * - GET|POST        /api/projects
 * - GET|PUT|DELETE  /api/projects/{id}
 * - POST            /api/projects/{id}/assets          multipart file 或 song_id
 * - POST            /api/projects/{id}/mixdown         202 {status, task_id}
 * - GET             /api/projects/{id}/mixdown/{task}
 * - GET             /api/audio-files/projects/{id}/... 素材/混音播放
 * - GET             /api/audio-files/projects/{id}/.../peaks
 *
 * 注意：后端工程 CRUD 返回 `{status, project}` 包装；GET mixdown 返回原始任务态。
 */
import { apiUrl, http } from '@/api/http'
import type {
  AssetUploadEnvelope,
  AudioProject,
  MixdownAccepted,
  MixdownTask,
  ProjectEnvelope,
  ProjectListEnvelope,
  ProjectSummary,
  ProjectUpdatePayload,
  TimelineAsset,
  WaveformPeaks,
} from './types'

export interface CreateProjectInput {
  title: string
  sample_rate?: number
}

export interface UploadAssetInput {
  file?: File
  songId?: string
}

export interface TimelineApi {
  listProjects(): Promise<ProjectSummary[]>
  getProject(projectId: string): Promise<AudioProject>
  createProject(input: CreateProjectInput): Promise<AudioProject>
  updateProject(projectId: string, payload: ProjectUpdatePayload): Promise<AudioProject>
  deleteProject(projectId: string): Promise<void>
  uploadAsset(projectId: string, input: UploadAssetInput): Promise<TimelineAsset>
  startMixdown(projectId: string): Promise<MixdownAccepted>
  getMixdown(projectId: string, taskId: string): Promise<MixdownTask>
  fetchPeaks(projectId: string, assetPath: string, points?: number): Promise<WaveformPeaks>
}

function unwrapProject(response: AudioProject | ProjectEnvelope): AudioProject {
  const value = 'project' in response ? response.project : response
  return normalizeProject(value)
}

/**
 * 容错归一化：真实后端始终返回完整契约对象；共享 Mock 的 `POST /api/projects`
 * 仍返回旧草案（name、无 assets/sample_rate），此处补齐数组与默认值避免渲染崩溃。
 */
function normalizeProject(value: Partial<AudioProject> & { name?: string }): AudioProject {
  return {
    id: value.id ?? '',
    title: value.title ?? value.name ?? '未命名工程',
    sample_rate: value.sample_rate ?? 44100,
    created_at: value.created_at ?? '',
    updated_at: value.updated_at ?? '',
    tracks: value.tracks ?? [],
    assets: value.assets ?? [],
  }
}

export function encodePath(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/** 素材播放 URL（asset.path 为项目内相对路径，如 assets/xxx.wav） */
export function projectAssetUrl(projectId: string, assetPath: string): string {
  return apiUrl(`/api/audio-files/projects/${encodeURIComponent(projectId)}/${encodePath(assetPath)}`)
}

/** 素材波形峰值 URL */
export function projectPeaksUrl(projectId: string, assetPath: string, points = 512): string {
  return apiUrl(
    `/api/audio-files/projects/${encodeURIComponent(projectId)}/${encodePath(assetPath)}/peaks?points=${points}`,
  )
}

/** 混音成品 URL（后端 audio_url 可能已是绝对/相对路径） */
export function mixdownAudioUrl(projectId: string, audioUrl: string | null | undefined): string {
  if (!audioUrl) return ''
  if (/^https?:\/\//.test(audioUrl)) return audioUrl
  if (audioUrl.startsWith('/')) return apiUrl(audioUrl)
  return apiUrl(
    `/api/audio-files/projects/${encodeURIComponent(projectId)}/mixdowns/${encodePath(audioUrl)}`,
  )
}

export const timelineApi: TimelineApi = {
  async listProjects() {
    const response = await http.get<ProjectListEnvelope>('/api/projects')
    return response.projects ?? []
  },

  async getProject(projectId) {
    const response = await http.get<AudioProject | ProjectEnvelope>(
      `/api/projects/${encodeURIComponent(projectId)}`,
    )
    return unwrapProject(response)
  },

  async createProject(input) {
    const response = await http.post<ProjectEnvelope>('/api/projects', {
      title: input.title,
      sample_rate: input.sample_rate,
    })
    return unwrapProject(response)
  },

  async updateProject(projectId, payload) {
    const response = await http.put<AudioProject | ProjectEnvelope>(
      `/api/projects/${encodeURIComponent(projectId)}`,
      payload,
    )
    return unwrapProject(response)
  },

  async deleteProject(projectId) {
    await http.delete<{ success?: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`)
  },

  async uploadAsset(projectId, input) {
    const form = new FormData()
    if (input.file) form.append('file', input.file, input.file.name)
    if (input.songId) form.append('song_id', input.songId)
    if (!input.file && !input.songId) throw new Error('必须提供音频文件或歌曲 id')
    const response = await http.post<AssetUploadEnvelope>(
      `/api/projects/${encodeURIComponent(projectId)}/assets`,
      form,
      { timeoutMs: 300_000 },
    )
    return response.asset
  },

  async startMixdown(projectId) {
    return http.post<MixdownAccepted>(`/api/projects/${encodeURIComponent(projectId)}/mixdown`)
  },

  async getMixdown(projectId, taskId) {
    return http.get<MixdownTask>(
      `/api/projects/${encodeURIComponent(projectId)}/mixdown/${encodeURIComponent(taskId)}`,
    )
  },

  async fetchPeaks(projectId, assetPath, points = 512) {
    const response = await http.get<WaveformPeaks>(
      `/api/audio-files/projects/${encodeURIComponent(projectId)}/${encodePath(assetPath)}/peaks`,
      { query: { points } },
    )
    return { peaks: response.peaks ?? [], duration: response.duration, cached: response.cached }
  },
}
