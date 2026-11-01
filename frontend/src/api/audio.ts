import { apiUrl, http } from './http'
import type {
  AudioCategory,
  AudioFileListResponse,
  AudioUploadResult,
  WaveformPeaksResponse,
} from './types'

function encodeFilename(filename: string): string {
  return filename
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export const audioApi = {
  upload(file: File): Promise<AudioUploadResult> {
    const form = new FormData()
    form.append('file', file, file.name)
    return http.post<AudioUploadResult>('/api/audio-uploads', form, { timeoutMs: 300_000 })
  },

  list(category: AudioCategory): Promise<AudioFileListResponse> {
    // 后端路由为 /api/audio-files/{category}（列表端点），不是 query 参数形式
    return http.get<AudioFileListResponse>(`/api/audio-files/${encodeURIComponent(category)}`)
  },

  peaks(category: AudioCategory, filename: string): Promise<WaveformPeaksResponse> {
    return http.get<WaveformPeaksResponse>(
      `/api/audio-files/${encodeURIComponent(category)}/${encodeFilename(filename)}/peaks`,
    )
  },

  /** 生成可直接用于 <audio src> / WaveSurfer 的 URL（带 API base，兼容跨源配置） */
  fileUrl(category: AudioCategory, filename: string): string {
    return apiUrl(`/api/audio-files/${encodeURIComponent(category)}/${encodeFilename(filename)}`)
  },
}
