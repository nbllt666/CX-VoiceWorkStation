import { apiUrl, http } from './http'
import type {
  VoiceRefAbRequest,
  VoiceRefAbResponse,
  VoiceRefCreateResponse,
  VoiceRefImportResponse,
  VoiceRefListResponse,
} from './types'

export interface VoiceRefCreateOptions {
  name?: string
  tags?: string
  rating?: number
}

function encodeId(id: string): string {
  return encodeURIComponent(id)
}

export const voiceRefsApi = {
  /** 列表摘要（id/name/tags/quality/pitch/engines/created_at）。 */
  list(): Promise<VoiceRefListResponse> {
    return http.get<VoiceRefListResponse>('/api/voice-refs')
  },

  /** 上传参考音频建卡（multipart）。 */
  create(file: File, options: VoiceRefCreateOptions = {}): Promise<VoiceRefCreateResponse> {
    const form = new FormData()
    form.append('file', file, file.name)
    form.append('name', options.name ?? '')
    form.append('tags', options.tags ?? '')
    form.append('rating', String(options.rating ?? 0))
    return http.post<VoiceRefCreateResponse>('/api/voice-refs', form, { timeoutMs: 300_000 })
  },

  /** 导入 .cxvoice 单卡或 .cxvoicelib 多卡包。 */
  importFile(file: File): Promise<VoiceRefImportResponse> {
    const form = new FormData()
    form.append('file', file, file.name)
    return http.post<VoiceRefImportResponse>('/api/voice-refs/import', form, {
      timeoutMs: 300_000,
    })
  },

  remove(id: string): Promise<{ status: string; id: string }> {
    return http.delete(`/api/voice-refs/${encodeId(id)}`)
  },

  /** 导出单卡 .cxvoice（浏览器直接下载，无需 fetch）。 */
  exportUrl(id: string): string {
    return apiUrl(`/api/voice-refs/${encodeId(id)}/export`)
  },

  /** 试听片段 preview.wav（后端仅以卡片内相对路径登记）。 */
  previewUrl(id: string): string {
    return apiUrl(`/api/voice-refs/${encodeId(id)}/preview`)
  },

  /** A/B 双引擎试听（可附带评分回写）。 */
  ab(id: string, payload: VoiceRefAbRequest): Promise<VoiceRefAbResponse> {
    return http.post<VoiceRefAbResponse>(`/api/voice-refs/${encodeId(id)}/ab`, payload, {
      timeoutMs: 300_000,
    })
  },
}
