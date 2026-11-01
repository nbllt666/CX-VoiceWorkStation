/**
 * 导出 API（T12 后端落地端点）。
 *
 * - 歌曲：GET /api/music/songs/{id}/export?format=wav|midi|musicxml（二进制流）
 * - 草稿：POST /api/music/drafts/{id}/export（body: {format}，返回下载信息）
 * - MP3 仅在服务端 ffmpeg 可用时暴露（前端条件显示）
 */
import { apiUrl, http } from './http'
import type { ExportFormat, ExportResult } from './types'

export const exportsApi = {
  /** 歌曲导出直链（WAV/MIDI/MusicXML 二进制响应） */
  songUrl(songId: string, format: ExportFormat): string {
    return `/api/music/songs/${encodeURIComponent(songId)}/export?format=${format}`
  },

  draft(draftId: string, format: ExportFormat): Promise<ExportResult> {
    return http.post<ExportResult>(
      `/api/music/drafts/${encodeURIComponent(draftId)}/export`,
      { format },
      { timeoutMs: 300_000 },
    )
  },

  /** 触发浏览器下载（歌曲导出为 GET 二进制流） */
  triggerSongDownload(songId: string, format: ExportFormat): void {
    if (typeof window === 'undefined') return
    window.open(apiUrl(exportsApi.songUrl(songId, format)), '_blank', 'noopener')
  },

  /** MP3 是否可用由后端 ffmpeg 探测决定；未知时按不可用处理 */
  mp3Available(status: { audio?: { mp3?: boolean } } | null | undefined): boolean {
    return Boolean(status?.audio?.mp3)
  },
}
