import { http } from './http'
import type {
  DeleteSongResponse,
  Score,
  SongListResponse,
  SynthesizeRequest,
  SynthesizeResponse,
  TaskInfo,
  ValidateScoreResponse,
} from './types'

/** GET /api/music/tasks 的响应：最近任务列表（字段为单任务详情的子集）。 */
export interface TaskListResponse {
  tasks: TaskInfo[]
}

/** 任务列表默认条数（与后端 `_DEFAULT_TASK_LIMIT` 对齐）。 */
export const DEFAULT_TASK_LIST_LIMIT = 50

export const musicApi = {
  validateScore(score: Score): Promise<ValidateScoreResponse> {
    return http.post<ValidateScoreResponse>('/api/music/score/validate', score)
  },

  importMusicXml(file: File): Promise<Score> {
    const form = new FormData()
    form.append('file', file, file.name)
    return http.post<Score>('/api/music/import-musicxml', form)
  },

  synthesize(payload: SynthesizeRequest): Promise<SynthesizeResponse> {
    return http.post<SynthesizeResponse>('/api/music/synthesize', payload)
  },

  getTask(songId: string): Promise<TaskInfo> {
    return http.get<TaskInfo>(`/api/music/tasks/${encodeURIComponent(songId)}`)
  },

  /**
   * 最近任务列表（后端按 created_at 倒序截断到 limit）。
   *
   * 用于任务中心挂载时补拉历史（刷新后不再只剩内存里的任务）。
   */
  listTasks(limit: number = DEFAULT_TASK_LIST_LIMIT): Promise<TaskListResponse> {
    return http.get<TaskListResponse>(`/api/music/tasks?limit=${encodeURIComponent(String(limit))}`)
  },

  listSongs(): Promise<SongListResponse> {
    return http.get<SongListResponse>('/api/music/songs')
  },

  getSong(songId: string): Promise<TaskInfo> {
    return http.get<TaskInfo>(`/api/music/songs/${encodeURIComponent(songId)}`)
  },

  deleteSong(songId: string): Promise<DeleteSongResponse> {
    return http.delete<DeleteSongResponse>(`/api/music/songs/${encodeURIComponent(songId)}`)
  },
}
