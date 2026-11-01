/**
 * SSE 客户端封装（T12 后端 /api/events 落地后生效；当前自动降级为轮询）。
 */
import { apiUrl } from './http'
import type { ServerEvent } from './types'

export interface EventSubscriptionHandlers {
  onEvent: (event: ServerEvent) => void
  onOpen?: () => void
  onError?: (error: Error) => void
}

export interface EventSubscriptionOptions {
  /** 事件 URL，默认 /api/events */
  url?: string
  /** 是否支持 EventSource（默认探测全局） */
  enabled?: boolean
}

function parseEvent(raw: string): ServerEvent | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed.type === 'string' && 'data' in parsed) {
      return {
        id: typeof parsed.id === 'string' ? parsed.id : undefined,
        type: parsed.type,
        data: (parsed.data as Record<string, unknown>) ?? {},
      }
    }
    return { type: 'message', data: parsed }
  } catch {
    return null
  }
}

export function isSseEnabled(): boolean {
  if (import.meta.env.VITE_SSE_ENABLED === '0') return false
  return typeof EventSource !== 'undefined'
}

export function subscribeEvents(
  handlers: EventSubscriptionHandlers,
  options: EventSubscriptionOptions = {},
): () => void {
  const enabled = options.enabled ?? isSseEnabled()
  if (!enabled || typeof EventSource === 'undefined') {
    handlers.onError?.(new Error('SSE 不可用，请使用轮询兜底'))
    return () => undefined
  }

  const source = new EventSource(options.url ?? apiUrl('/api/events'))
  let closed = false

  const dispatch = (raw: string) => {
    const event = parseEvent(raw)
    if (event) handlers.onEvent(event)
  }

  source.onopen = () => handlers.onOpen?.()
  source.onmessage = (message) => dispatch(message.data)
  // 命名事件（T12 /api/events）：task.updated 为任务中心主通道
  source.addEventListener('task', (event) => {
    dispatch((event as MessageEvent).data)
  })
  source.addEventListener('task.updated', (event) => {
    dispatch((event as MessageEvent).data)
  })
  source.onerror = () => {
    if (closed) return
    handlers.onError?.(new Error('SSE 连接中断'))
  }

  return () => {
    closed = true
    source.close()
  }
}
