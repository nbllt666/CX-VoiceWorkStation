import { http } from './http'
import type { SvcInferRequest, SvcInferResult, SvcModelsResponse } from './types'

export const svcApi = {
  infer(payload: SvcInferRequest): Promise<SvcInferResult> {
    return http.post<SvcInferResult>('/api/sovits-svc/infer', payload, { timeoutMs: 300_000 })
  },

  models(): Promise<SvcModelsResponse> {
    return http.get<SvcModelsResponse>('/api/sovits-svc/models')
  },
}
