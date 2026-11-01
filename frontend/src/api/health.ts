import { http } from './http'
import type { HealthResponse } from './types'

export const healthApi = {
  /** 轻量健康检查：短超时，不做内容请求 */
  get(): Promise<HealthResponse> {
    return http.get<HealthResponse>('/health', { timeoutMs: 5_000 })
  },
}
