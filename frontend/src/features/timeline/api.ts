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
 * 并发写保护（契约 1.1.0）：PUT 带 `If-Match: "<revision>"`，412 映射为
 * `ProjectConflictError`（含 currentRevision/updatedAt），不得吞成通用保存失败。
 */
import { apiUrl, http, isApiError } from '@/api/http'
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

/** GET 返回的工程对象始终带 revision（1.1.0 契约；缺失按 1 补齐） */
export type AudioProjectWithRevision = AudioProject & { revision: number }

/** PUT 条件请求参数（If-Match 依据） */
export interface ProjectUpdateOptions {
  /** 期望的服务端 revision；缺省/非正数时不带 If-Match（旧客户端兼容覆盖） */
  ifMatch?: number | null
}

/** 服务端 412 的结构化冲突信息 */
export interface ProjectConflictInfo {
  currentRevision: number
  updatedAt: string | null
}

/** 412 专用错误：调用方据此弹冲突提示，不得吞成通用保存失败 */
export class ProjectConflictError extends Error {
  readonly name = 'ProjectConflictError'
  readonly currentRevision: number
  readonly updatedAt: string | null

  constructor(info: ProjectConflictInfo) {
    super(
      `工程已被其他窗口修改（服务端版本 ${info.currentRevision}${
        info.updatedAt ? `，更新于 ${info.updatedAt}` : ''
      }）`,
    )
    this.currentRevision = info.currentRevision
    this.updatedAt = info.updatedAt
  }
}

export function isProjectConflictError(value: unknown): value is ProjectConflictError {
  return (
    value instanceof ProjectConflictError ||
    (value instanceof Error && value.name === 'ProjectConflictError')
  )
}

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
  updateProject(
    projectId: string,
    payload: ProjectUpdatePayload,
    options?: ProjectUpdateOptions,
  ): Promise<AudioProject>
  deleteProject(projectId: string): Promise<void>
  uploadAsset(
    projectId: string,
    input: UploadAssetInput,
  ): Promise<{ asset: TimelineAsset; revision: number | null }>
  startMixdown(projectId: string): Promise<MixdownAccepted>
  getMixdown(projectId: string, taskId: string): Promise<MixdownTask>
  fetchPeaks(projectId: string, assetPath: string, points?: number): Promise<WaveformPeaks>
}

function unwrapProject(response: AudioProject | ProjectEnvelope): AudioProjectWithRevision {
  const value = 'project' in response ? response.project : response
  return normalizeProject(value)
}

/**
 * 容错归一化：真实后端始终返回完整契约对象；共享 Mock 的 `POST /api/projects`
 * 仍返回旧草案（name、无 assets/sample_rate），此处补齐数组与默认值避免渲染崩溃。
 */
function normalizeProject(value: Partial<AudioProject> & { name?: string }): AudioProjectWithRevision {
  const revision = (value as { revision?: unknown }).revision
  return {
    id: value.id ?? '',
    title: value.title ?? value.name ?? '未命名工程',
    sample_rate: value.sample_rate ?? 44100,
    created_at: value.created_at ?? '',
    updated_at: value.updated_at ?? '',
    revision:
      typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
        ? Math.trunc(revision)
        : 1,
    tracks: value.tracks ?? [],
    assets: value.assets ?? [],
  }
}

/** 从工程对象取 revision（缺失/非法按 1，兼容 Mock 与 1.0.0 旧数据） */
export function projectRevision(project: AudioProject | null | undefined): number {
  const revision = (project as { revision?: unknown } | null | undefined)?.revision
  return typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
    ? Math.trunc(revision)
    : 1
}

/** 解析 412 body（`{detail: {code, current_revision, updated_at}}`，兼容已解包的 detail） */
function readConflictInfo(details: unknown): ProjectConflictInfo {
  const record = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>
  const nested = record.detail
  const source = (nested && typeof nested === 'object' ? nested : record) as Record<string, unknown>
  const revision = source.current_revision
  return {
    currentRevision:
      typeof revision === 'number' && Number.isFinite(revision) && revision >= 1
        ? Math.trunc(revision)
        : 1,
    updatedAt: typeof source.updated_at === 'string' ? source.updated_at : null,
  }
}

/** 412 结构化冲突；其余错误原样抛出（不吞通用失败语义） */
function mapWriteError(cause: unknown): unknown {
  if (isApiError(cause) && cause.status === 412) {
    return new ProjectConflictError(readConflictInfo(cause.details))
  }
  return cause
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

  async updateProject(projectId, payload, options) {
    const ifMatch = options?.ifMatch
    const headers: Record<string, string> = {}
    if (typeof ifMatch === 'number' && Number.isFinite(ifMatch) && ifMatch >= 1) {
      headers['If-Match'] = `"${Math.trunc(ifMatch)}"`
    }
    try {
      const response = await http.put<AudioProject | ProjectEnvelope>(
        `/api/projects/${encodeURIComponent(projectId)}`,
        payload,
        Object.keys(headers).length > 0 ? { headers } : undefined,
      )
      return unwrapProject(response)
    } catch (cause) {
      throw mapWriteError(cause)
    }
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
    // #63/B1：上传/登记会写入并让服务端 revision +1，必须把新 revision 带回 store，
    // 否则紧接着的 PUT If-Match 必然过期，正常导入就会弹伪冲突。
    return {
      asset: response.asset,
      revision: typeof response.revision === 'number' ? response.revision : null,
    }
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
