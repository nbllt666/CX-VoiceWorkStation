/**
 * 统一 HTTP 客户端。
 *
 * - base：VITE_API_BASE（空 = 同源；开发期由 Vite proxy 转发，生产期由 /ui/ 同源托管）
 * - 超时：AbortController 硬超时（默认 300s），可被外部 signal 取消
 * - 错误：统一映射为 ApiError{status,code,message,details,url}，
 *   兼容 FastAPI `detail` 与 CommandResult `error{code,message}`
 * - Mock：VITE_MOCK=1 时走本地 Mock 处理器，不发真实请求
 */
import { handleMockRequest, MockHttpError } from './mock/handler'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export const DEFAULT_TIMEOUT_MS = 300_000

export type ApiErrorCode =
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK'
  | 'PARSE_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'CONFLICT'
  | 'UNPROCESSABLE_ENTITY'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'BAD_GATEWAY'
  | 'SERVICE_UNAVAILABLE'
  | 'HTTP_ERROR'
  | 'MOCK_NOT_FOUND'
  | string

export class ApiError extends Error {
  readonly name = 'ApiError'
  readonly status: number
  readonly code: ApiErrorCode
  readonly details?: unknown
  readonly method: string
  readonly url: string
  readonly retryable: boolean

  constructor(params: {
    status: number
    code: ApiErrorCode
    message: string
    method?: string
    url?: string
    details?: unknown
  }) {
    super(params.message)
    this.status = params.status
    this.code = params.code
    this.details = params.details
    this.method = params.method ?? 'GET'
    this.url = params.url ?? ''
    this.retryable = params.status === 429 || params.status >= 500
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError || (value instanceof Error && value.name === 'ApiError')
}

const STATUS_CODE_MAP: Record<number, ApiErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  500: 'SERVER_ERROR',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
}

export const apiBaseUrl = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '')

export function apiUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path
  return `${apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`
}

export function isMockEnabled(): boolean {
  return import.meta.env.VITE_MOCK === '1'
}

function statusCode(status: number): ApiErrorCode {
  return STATUS_CODE_MAP[status] ?? 'HTTP_ERROR'
}

function extractMessage(data: unknown, fallback: string): string {
  if (typeof data === 'string' && data.trim()) return data
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    const detail = record.detail
    if (typeof detail === 'string' && detail.trim()) return detail
    if (Array.isArray(detail)) return detail.map((item) => String(item)).join('; ')
    const error = record.error
    if (typeof error === 'string' && error.trim()) return error
    if (error && typeof error === 'object') {
      const message = (error as Record<string, unknown>).message
      if (typeof message === 'string' && message.trim()) return message
    }
    const message = record.message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

function extractCode(data: unknown, status: number): ApiErrorCode {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    const error = record.error
    if (error && typeof error === 'object') {
      const code = (error as Record<string, unknown>).code
      if (typeof code === 'string' && code) return code
    }
    if (typeof record.code === 'string' && record.code) return record.code
  }
  return statusCode(status)
}

function buildHttpError(data: unknown, status: number, method: string, url: string): ApiError {
  const message = extractMessage(data, `请求失败（HTTP ${status}）`)
  const details =
    data && typeof data === 'object' && 'error' in (data as Record<string, unknown>)
      ? (data as Record<string, unknown>).error
      : data
  return new ApiError({
    status,
    code: extractCode(data, status),
    message,
    method,
    url,
    details,
  })
}

function toApiError(error: unknown, method: string, url: string): ApiError {
  if (isApiError(error)) return error
  if (error instanceof MockHttpError) {
    return new ApiError({
      status: error.status,
      code: statusCode(error.status),
      message: error.message,
      method,
      url,
    })
  }
  if (error instanceof Error) {
    return new ApiError({ status: 0, code: 'NETWORK', message: error.message, method, url })
  }
  return new ApiError({ status: 0, code: 'NETWORK', message: '未知请求错误', method, url })
}

export interface RequestOptions {
  method?: HttpMethod
  /** JSON 对象；FormData/Blob/URLSearchParams 原样发送且不注入 content-type */
  body?: unknown
  query?: Record<string, string | number | boolean | undefined | null>
  timeoutMs?: number
  signal?: AbortSignal
  headers?: Record<string, string>
}

function withQuery(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>,
): string {
  if (!query) return path
  const params = new URLSearchParams()
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null) return
    params.append(key, String(value))
  })
  const search = params.toString()
  if (!search) return path
  return `${path}${path.includes('?') ? '&' : '?'}${search}`
}

function isRawBody(body: unknown): boolean {
  return (
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    body instanceof URLSearchParams
  )
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const pathWithQuery = withQuery(path, options.query)
  const url = apiUrl(pathWithQuery)

  if (isMockEnabled()) {
    try {
      return await handleMockRequest<T>(method, pathWithQuery, options.body)
    } catch (error) {
      throw toApiError(error, method, pathWithQuery)
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const externalAbort = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', externalAbort, { once: true })
  }

  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers }
  let body: BodyInit | undefined
  if (options.body !== undefined && method !== 'GET') {
    if (isRawBody(options.body)) {
      body = options.body as BodyInit
    } else {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
  }

  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      credentials: 'same-origin',
    })
  } catch (error) {
    if (timedOut) {
      throw new ApiError({
        status: 0,
        code: 'TIMEOUT',
        message: `请求超时（>${Math.round(timeoutMs / 1000)}s）`,
        method,
        url,
      })
    }
    if (options.signal?.aborted || controller.signal.aborted) {
      throw new ApiError({ status: 0, code: 'ABORTED', message: '请求已取消', method, url })
    }
    const message = error instanceof Error ? error.message : '网络请求失败'
    throw new ApiError({ status: 0, code: 'NETWORK', message, method, url })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', externalAbort)
  }

  if (response.status === 204) return undefined as T

  const raw = await response.text()
  let data: unknown = undefined
  if (raw) {
    try {
      data = JSON.parse(raw)
    } catch {
      data = raw
    }
  }

  if (!response.ok) {
    throw buildHttpError(data, response.status, method, url)
  }
  return data as T
}

export const http = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    request<T>(path, { ...options, method: 'DELETE' }),
}
