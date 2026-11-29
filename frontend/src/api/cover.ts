import { http } from './http'
import type {
  CoverAnalysisRequest,
  CoverAnalysisResult,
  CoverStatusResponse,
  ModelProfilesResponse,
} from './types'

/** 异步分析任务阶段（与后端 workstation/api/cover.py 的阶段枚举对齐）。 */
export type CoverAnalyzeStage = 'validating' | 'separating' | 'analyzing' | 'advising' | 'done'

/** 异步分析任务状态；终态为 success / failed / cancelled。 */
export type CoverAnalyzeTaskStatus =
  | 'queued'
  | 'running'
  | 'success'
  | 'failed'
  | 'cancelled'

/** `POST /api/cover/analyze?async=1` 的 202 应答。 */
export interface CoverAnalyzeAccepted {
  status: 'accepted'
  task_id: string
}

/** `GET /api/cover/analyze/{task_id}` 的任务快照。 */
export interface CoverAnalyzeTask {
  task_id: string
  status: CoverAnalyzeTaskStatus
  /** 0-100，只在后端真实边界跳变（校验 10 / 分离 55 / 分析 85 / 建议 95 / 结束 100）。 */
  progress: number
  stage: CoverAnalyzeStage
  error?: string | null
  result?: CoverAnalysisResult | null
}

/**
 * 提交应答：支持异步的后端返回 `accepted`；
 * 旧后端或忽略 query 的实现（如 Mock 处理器）直接返回同步结果。
 */
export type CoverAnalyzeStartResponse = CoverAnalyzeAccepted | CoverAnalysisResult

/** 判定提交应答是否为异步任务（否则按同步结果处理）。 */
export function isAcceptedAnalyze(
  value: CoverAnalyzeStartResponse,
): value is CoverAnalyzeAccepted {
  return typeof (value as CoverAnalyzeAccepted).task_id === 'string'
}

export const coverApi = {
  /** 同步分析（历史口径；异步提交不可用时的回退路径，响应体不变）。 */
  analyze(payload: CoverAnalysisRequest): Promise<CoverAnalysisResult> {
    return http.post<CoverAnalysisResult>('/api/cover/analyze', payload, { timeoutMs: 300_000 })
  },

  /**
   * 异步提交（`?async=1`）：服务端支持时 202 + task_id；
   * 不支持时（旧后端 / Mock 忽略 query）直接拿到同步结果，调用方按同步渲染。
   */
  analyzeStart(payload: CoverAnalysisRequest): Promise<CoverAnalyzeStartResponse> {
    return http.post<CoverAnalyzeStartResponse>('/api/cover/analyze', payload, {
      query: { async: 1 },
      // GN-004 F8：旧后端/Mock 会忽略 async 并在此请求内同步跑完分析，
      // 故超时与同步口径一致（300s），否则长音频回退路径会误报超时。
      timeoutMs: 300_000,
    })
  },

  /** 轮询任务状态/进度/结果（1s 间隔由页面层控制）。 */
  analyzeTask(taskId: string): Promise<CoverAnalyzeTask> {
    return http.get<CoverAnalyzeTask>(`/api/cover/analyze/${encodeURIComponent(taskId)}`, {
      timeoutMs: 30_000,
    })
  },

  /** 取消任务：服务端状态置 cancelled 且不再返回结果。 */
  cancelAnalyze(taskId: string): Promise<CoverAnalyzeTask> {
    return http.delete<CoverAnalyzeTask>(`/api/cover/analyze/${encodeURIComponent(taskId)}`, {
      timeoutMs: 30_000,
    })
  },

  status(): Promise<CoverStatusResponse> {
    return http.get<CoverStatusResponse>('/api/cover/status')
  },

  modelProfiles(): Promise<ModelProfilesResponse> {
    return http.get<ModelProfilesResponse>('/api/cover/model-profiles')
  },
}
