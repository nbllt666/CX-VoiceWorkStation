import { http } from './http'
import type {
  CoverAnalysisRequest,
  CoverAnalysisResult,
  CoverStatusResponse,
  ModelProfilesResponse,
} from './types'

export const coverApi = {
  analyze(payload: CoverAnalysisRequest): Promise<CoverAnalysisResult> {
    return http.post<CoverAnalysisResult>('/api/cover/analyze', payload, { timeoutMs: 300_000 })
  },

  status(): Promise<CoverStatusResponse> {
    return http.get<CoverStatusResponse>('/api/cover/status')
  },

  modelProfiles(): Promise<ModelProfilesResponse> {
    return http.get<ModelProfilesResponse>('/api/cover/model-profiles')
  },
}
