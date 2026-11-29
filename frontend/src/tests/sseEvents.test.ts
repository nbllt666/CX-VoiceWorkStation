import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSseEnabled, subscribeEvents } from '@/api/events'

class FakeEventSource {
  static last: FakeEventSource | null = null
  readonly url: string
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  private listeners = new Map<string, Array<(event: MessageEvent) => void>>()
  closed = false

  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  emit(type: string, payload: string): void {
    const event = { data: payload } as MessageEvent
    this.listeners.get(type)?.forEach((listener) => listener(event))
    if (type === 'message') this.onmessage?.(event)
  }

  close(): void {
    this.closed = true
  }
}

beforeEach(() => {
  FakeEventSource.last = null
  vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_SSE_ENABLED', '0')
})

describe('subscribeEvents（T12 命名事件）', () => {
  it('task.updated 命名事件被解析并回调', () => {
    const onEvent = vi.fn()
    const close = subscribeEvents({ onEvent }, { enabled: true, url: '/api/events' })
    const source = FakeEventSource.last as FakeEventSource
    source.emit(
      'task.updated',
      JSON.stringify({
        type: 'task.updated',
        data: { song_id: 'song-1', title: '唱', status: 'running', progress: 0.4 },
      }),
    )
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'task.updated',
        data: expect.objectContaining({ song_id: 'song-1' }),
      }),
    )
    close()
    expect(source.closed).toBe(true)
  })
})

/**
 * 10#5：事件解析 / 重连 / 错误分支的覆盖（`api/events.ts` 的真实分支）。
 */
describe('subscribeEvents（解析：命名事件与兜底）', () => {
  it('`task` 命名事件与 `message` 通道都被解析', () => {
    const onEvent = vi.fn()
    subscribeEvents({ onEvent }, { enabled: true, url: '/api/events' })
    const source = FakeEventSource.last as FakeEventSource

    source.emit('task', JSON.stringify({ type: 'task', data: { song_id: 'song-2' } }))
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'task', data: { song_id: 'song-2' } }),
    )

    source.emit('message', JSON.stringify({ type: 'task.updated', data: { song_id: 'song-3' } }))
    expect(onEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'task.updated', data: { song_id: 'song-3' } }),
    )
    expect(onEvent).toHaveBeenCalledTimes(2)
  })

  it('无 type 的 JSON 兜底为 message（data 保留原始对象）', () => {
    const onEvent = vi.fn()
    subscribeEvents({ onEvent }, { enabled: true, url: '/api/events' })
    const source = FakeEventSource.last as FakeEventSource

    source.emit('message', JSON.stringify({ hello: 'world' }))
    expect(onEvent).toHaveBeenCalledWith({ type: 'message', data: { hello: 'world' } })
  })

  it('带 type 的消息透传 id', () => {
    const onEvent = vi.fn()
    subscribeEvents({ onEvent }, { enabled: true, url: '/api/events' })
    const source = FakeEventSource.last as FakeEventSource

    source.emit('task', JSON.stringify({ id: 'evt-9', type: 'task', data: { song_id: 's' } }))
    expect(onEvent).toHaveBeenCalledWith({ id: 'evt-9', type: 'task', data: { song_id: 's' } })
  })

  it('非法 JSON 与空 payload 被丢弃（不触发 onEvent）', () => {
    const onEvent = vi.fn()
    subscribeEvents({ onEvent }, { enabled: true, url: '/api/events' })
    const source = FakeEventSource.last as FakeEventSource

    source.emit('message', '{not-json')
    source.emit('message', '')
    expect(onEvent).not.toHaveBeenCalled()
  })
})

describe('subscribeEvents（连接与错误分支）', () => {
  it('onopen 回调 onOpen；onerror 回调 onError，关闭后不再回调（重连分支）', () => {
    const onOpen = vi.fn()
    const onError = vi.fn()
    const close = subscribeEvents({ onEvent: vi.fn(), onOpen, onError }, { enabled: true })

    const source = FakeEventSource.last as FakeEventSource
    // 未传 url 时走 apiUrl('/api/events') 默认值
    expect(source.url).toContain('/api/events')

    source.onopen?.()
    expect(onOpen).toHaveBeenCalledTimes(1)

    source.onerror?.()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(new Error('SSE 连接中断'))

    // 已关闭的连接不再上报错误（避免卸载后又触发重连提示）
    close()
    source.onerror?.()
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('enabled=false 时不建立连接，直接给出轮询兜底提示', () => {
    const onError = vi.fn()
    const close = subscribeEvents({ onEvent: vi.fn(), onError }, { enabled: false })

    expect(FakeEventSource.last).toBeNull()
    expect(onError).toHaveBeenCalledWith(new Error('SSE 不可用，请使用轮询兜底'))
    expect(() => close()).not.toThrow()
  })

  it('VITE_SSE_ENABLED=0 时 isSseEnabled=false，且不建立连接', () => {
    vi.stubEnv('VITE_SSE_ENABLED', '0')
    expect(isSseEnabled()).toBe(false)

    const onEvent = vi.fn()
    const onError = vi.fn()
    const close = subscribeEvents({ onEvent, onError })
    expect(FakeEventSource.last).toBeNull()
    expect(onEvent).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(new Error('SSE 不可用，请使用轮询兜底'))
    expect(() => close()).not.toThrow()
  })

  it('全局无 EventSource 时 isSseEnabled=false 并降级（不抛异常）', () => {
    vi.stubEnv('VITE_SSE_ENABLED', '1')
    vi.stubGlobal('EventSource', undefined)

    expect(isSseEnabled()).toBe(false)
    const onError = vi.fn()
    const close = subscribeEvents({ onEvent: vi.fn(), onError })
    expect(onError).toHaveBeenCalledWith(new Error('SSE 不可用，请使用轮询兜底'))
    expect(() => close()).not.toThrow()
  })
})
