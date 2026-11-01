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
