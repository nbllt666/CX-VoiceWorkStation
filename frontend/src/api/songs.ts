import { http } from './http'
import type { DeleteSongResponse, SongListResponse, TaskInfo } from './types'

export const songsApi = {
  list(): Promise<SongListResponse> {
    return http.get<SongListResponse>('/api/music/songs')
  },

  get(songId: string): Promise<TaskInfo> {
    return http.get<TaskInfo>(`/api/music/songs/${encodeURIComponent(songId)}`)
  },

  remove(songId: string): Promise<DeleteSongResponse> {
    return http.delete<DeleteSongResponse>(`/api/music/songs/${encodeURIComponent(songId)}`)
  },
}
