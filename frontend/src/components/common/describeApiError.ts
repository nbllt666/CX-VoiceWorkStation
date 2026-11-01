import { isApiError } from '@/api/http'

/**
 * 把网络/接口异常转成可读文案（优先服务端 detail，其次 Error.message）。
 * 页面层统一使用，避免每个面板各自拼错误字符串。
 */
export function describeApiError(error: unknown, fallback: string): string {
  if (isApiError(error)) return error.message || fallback
  if (error instanceof Error && error.message) return error.message
  return fallback
}

/** 判断是否为分离引擎未就绪的 503（后端 detail 含 setup 指引）。 */
export function isServiceUnavailable(error: unknown): boolean {
  return isApiError(error) && error.status === 503
}
