import { http } from './http'
import type {
  SvcDiagnosticsResponse,
  SvcEngineModelsResponse,
  SvcEnginesResponse,
  SvcInferRequest,
  SvcInferResult,
  SvcModelsResponse,
} from './types'

export const svcApi = {
  /** 三引擎就绪列表（固定顺序 sovits_svc/seedvc/yingmusic）。 */
  engines(): Promise<SvcEnginesResponse> {
    return http.get<SvcEnginesResponse>('/api/svc/engines')
  },

  /** 指定引擎的模型/权重列表（未知引擎由后端返回 400）。 */
  engineModels(engineId: string): Promise<SvcEngineModelsResponse> {
    return http.get<SvcEngineModelsResponse>(
      `/api/svc/engines/${encodeURIComponent(engineId)}/models`,
    )
  },

  /** 统一推理入口（engine 缺省由后端取配置默认引擎）。 */
  infer(payload: SvcInferRequest): Promise<SvcInferResult> {
    return http.post<SvcInferResult>('/api/svc/infer', payload, { timeoutMs: 300_000 })
  },

  /** 最近 20 次推理诊断（进程内环形缓冲）。 */
  diagnostics(): Promise<SvcDiagnosticsResponse> {
    return http.get<SvcDiagnosticsResponse>('/api/svc/diagnostics')
  },

  /** 旧版兼容：So-VITS-SVC 模型列表。 */
  models(): Promise<SvcModelsResponse> {
    return http.get<SvcModelsResponse>('/api/sovits-svc/models')
  },
}
