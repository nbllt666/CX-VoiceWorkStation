import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, request } from '@/api/http'

interface FakeResponse {
  ok: boolean
  status: number
  text: () => Promise<string>
}

function fakeResponse(body: unknown, status = 200): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

describe('http 错误映射与超时', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MOCK', '0')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.stubEnv('VITE_MOCK', '1')
  })

  it('FastAPI detail → ApiError(NOT_FOUND)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => fakeResponse({ detail: '歌曲不存在: abc' }, 404)),
    )
    const error = await request('/api/music/songs/abc').catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, code: 'NOT_FOUND', message: '歌曲不存在: abc' })
  })

  it('CommandResult error.code 优先作为错误码', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        fakeResponse(
          { success: false, error: { code: 'DRAFT_NOT_FOUND', message: '草稿不存在', details: { draft_id: 'd1' } } },
          404,
        ),
      ),
    )
    const error = await request('/api/music/drafts/d1').catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, code: 'DRAFT_NOT_FOUND', message: '草稿不存在' })
  })

  it('硬超时映射为 TIMEOUT', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }),
    )
    const error = await request('/api/slow', { timeoutMs: 30 }).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ code: 'TIMEOUT', status: 0 })
  })

  it('网络异常映射为 NETWORK', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))))
    const error = await request('/api/offline').catch((value: unknown) => value)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ code: 'NETWORK', message: 'ECONNREFUSED' })
  })

  it('204 返回 undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 204, text: async () => '' })))
    await expect(request('/api/empty')).resolves.toBeUndefined()
  })

  it('Mock 模式不发起 fetch', async () => {
    vi.stubEnv('VITE_MOCK', '1')
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const health = await request<{ status: string }>('/health')
    expect(health.status).toBe('healthy')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
