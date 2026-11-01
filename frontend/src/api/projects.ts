import { http } from './http'
import type {
  AudioProject,
  MixdownResponse,
  ProjectClip,
  ProjectListResponse,
  ProjectTrack,
} from './types'

export interface CreateProjectRequest {
  name: string
  sample_rate?: number
  tracks?: ProjectTrack[]
}

export interface UpdateProjectRequest {
  name?: string
  sample_rate?: number
  tracks?: ProjectTrack[]
}

export interface AddAssetRequest {
  file: File
  track_id?: string
  clip?: Partial<ProjectClip>
}

export const projectsApi = {
  list(): Promise<ProjectListResponse> {
    return http.get<ProjectListResponse>('/api/projects')
  },

  get(projectId: string): Promise<AudioProject> {
    return http.get<AudioProject>(`/api/projects/${encodeURIComponent(projectId)}`)
  },

  create(payload: CreateProjectRequest): Promise<AudioProject> {
    return http.post<AudioProject>('/api/projects', payload)
  },

  update(projectId: string, payload: UpdateProjectRequest): Promise<AudioProject> {
    return http.put<AudioProject>(`/api/projects/${encodeURIComponent(projectId)}`, payload)
  },

  remove(projectId: string): Promise<{ success: boolean }> {
    return http.delete<{ success: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`)
  },

  addAsset(projectId: string, payload: AddAssetRequest): Promise<AudioProject> {
    const form = new FormData()
    form.append('file', payload.file, payload.file.name)
    if (payload.track_id) form.append('track_id', payload.track_id)
    if (payload.clip) form.append('clip', JSON.stringify(payload.clip))
    return http.post<AudioProject>(`/api/projects/${encodeURIComponent(projectId)}/assets`, form, {
      timeoutMs: 300_000,
    })
  },

  mixdown(projectId: string): Promise<MixdownResponse> {
    return http.post<MixdownResponse>(`/api/projects/${encodeURIComponent(projectId)}/mixdown`)
  },

  getMixdown(projectId: string, taskId: string): Promise<MixdownResponse> {
    return http.get<MixdownResponse>(
      `/api/projects/${encodeURIComponent(projectId)}/mixdown/${encodeURIComponent(taskId)}`,
    )
  },
}
