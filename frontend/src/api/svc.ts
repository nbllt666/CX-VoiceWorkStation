import { http } from './http'
import type {
  SvcDiagnosticsResponse,
  SvcEngineModelsResponse,
  SvcEnginesResponse,
  SvcInferRequest,
  SvcInferResult,
  SvcInstallRequest,
  SvcInstallTask,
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

  /**
   * 触发零样本引擎在线安装。
   *
   * - 内置引擎（sovits_svc）/未知引擎由后端返回 400；
   * - 运行中重复触发返回 200 + 同一 task_id（不会并发启动第二个子进程）。
   */
  installEngine(engineId: string, params?: SvcInstallRequest): Promise<SvcInstallTask> {
    return http.post<SvcInstallTask>(
      `/api/svc/engines/${encodeURIComponent(engineId)}/install`,
      params ?? {},
    )
  },

  /** 指定引擎的安装任务状态（无任务时 status=idle）。 */
  getInstallStatus(engineId: string): Promise<SvcInstallTask> {
    return http.get<SvcInstallTask>(
      `/api/svc/engines/${encodeURIComponent(engineId)}/install`,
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
