import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { subscribeEvents } from '@/api/events'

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
