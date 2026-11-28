import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadAttachment,
  exportsApi,
  parseContentDispositionFilename,
  triggerBlobDownload,
} from '@/api/exports'
import { ApiError } from '@/api/http'

/**
 * 二进制导出下载链路单测（P0-2 回归）。
 *
 * 后端导出响应是附件流而非 JSON，前端必须 fetch → blob → `<a download>` 落盘；
 * 这里 mock fetch 与 `URL.createObjectURL`，断言文件名解析与落盘触发。
 */

const createObjectURL = vi.fn((_blob: Blob) => 'blob:mock-url')
const revokeObjectURL = vi.fn((_url: string) => undefined)

function installObjectUrlStubs(): void {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  })
}

interface FakeResponseInit {
  status?: number
  headers?: Record<string, string>
  bytes?: number[]
  text?: string
}

function fakeResponse(init: FakeResponseInit = {}): Response {
  const status = init.status ?? 200
  const headerMap = new Map(
    Object.entries(init.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  )
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headerMap.get(name.toLowerCase()) ?? null },
    blob: async () => new Blob([new Uint8Array(init.bytes ?? [0x4d, 0x54, 0x68, 0x64])]),
    text: async () => init.text ?? '',
  } as unknown as Response
}

let fetchMock: ReturnType<typeof vi.fn>
let clickSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  installObjectUrlStubs()
  fetchMock = vi.fn(async () => fakeResponse())
  vi.stubGlobal('fetch', fetchMock)
  clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function lastAnchor(): HTMLAnchorElement {
  const instances = clickSpy.mock.instances
  expect(instances.length).toBeGreaterThan(0)
  return instances[instances.length - 1] as unknown as HTMLAnchorElement
}

describe('parseContentDispositionFilename', () => {
  it('优先解析 RFC 5987 filename*（中文名百分号编码）', () => {
    const header =
      'attachment; filename="export.mid"; filename*=UTF-8\'\'%E5%AF%BC%E5%87%BA%E6%B5%8B%E8%AF%95%E6%AD%8C.mid'
    expect(parseContentDispositionFilename(header)).toBe('导出测试歌.mid')
  })

  it('无 filename* 时回退 filename', () => {
    expect(parseContentDispositionFilename('attachment; filename="song.musicxml"')).toBe(
      'song.musicxml',
    )
  })

  it('filename* 解码失败时回退 filename', () => {
    expect(
      parseContentDispositionFilename(
        'attachment; filename="fallback.mid"; filename*=UTF-8\'\'%E4%B8',
      ),
    ).toBe('fallback.mid')
  })

  it('缺失或空头返回 null', () => {
    expect(parseContentDispositionFilename(null)).toBeNull()
    expect(parseContentDispositionFilename('')).toBeNull()
    expect(parseContentDispositionFilename('attachment')).toBeNull()
  })
})

describe('triggerBlobDownload', () => {
  it('创建 object URL 并点击带 download 属性的临时 <a>，随后释放 object URL', async () => {
    triggerBlobDownload(new Blob([new Uint8Array([1, 2, 3])]), '测试歌.mid')

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const anchor = lastAnchor()
    expect(anchor.download).toBe('测试歌.mid')
    expect(anchor.href).toBe('blob:mock-url')
    await vi.waitFor(() => {
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url')
    })
    expect(document.querySelectorAll('a[download]')).toHaveLength(0)
  })
})

describe('downloadAttachment', () => {
  it('POST 发送 {format} 并按 Content-Disposition 落盘', async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        headers: {
          'content-type': 'audio/midi',
          'content-disposition': "attachment; filename*=UTF-8''%E6%9B%B2%E5%AD%90.mid",
        },
      }),
    )

    const filename = await downloadAttachment({
      url: '/api/music/drafts/dr_1/export',
      method: 'POST',
      body: { format: 'midi' },
      fallbackFilename: 'draft-dr_1.mid',
    })

    expect(filename).toBe('曲子.mid')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/music/drafts/dr_1/export')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ format: 'midi' })
    expect(lastAnchor().download).toBe('曲子.mid')
  })

  it('无 Content-Disposition 时回退默认文件名', async () => {
    const filename = await downloadAttachment({
      url: '/api/music/drafts/dr_2/export',
      method: 'POST',
      body: { format: 'musicxml' },
      fallbackFilename: 'draft-dr_2.musicxml',
    })
    expect(filename).toBe('draft-dr_2.musicxml')
    expect(lastAnchor().download).toBe('draft-dr_2.musicxml')
  })

  it('非 2xx 时抛出带后端中文 detail 的 ApiError，且不触发落盘', async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        status: 400,
        text: JSON.stringify({
          detail: '草稿不含音频，请先在任务中心完成合成后导出音频（需要提供合成任务 song_id）',
        }),
      }),
    )

    await expect(
      downloadAttachment({
        url: '/api/music/drafts/dr_3/export',
        method: 'POST',
        body: { format: 'wav' },
        fallbackFilename: 'draft-dr_3.wav',
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: expect.stringContaining('草稿不含音频'),
    })
    expect(clickSpy).not.toHaveBeenCalled()
  })

  it('空 body 视为导出失败', async () => {
    fetchMock.mockResolvedValueOnce(fakeResponse({ bytes: [] }))
    await expect(
      downloadAttachment({ url: '/api/music/drafts/dr_4/export', fallbackFilename: 'a.mid' }),
    ).rejects.toBeInstanceOf(ApiError)
  })
})

describe('exportsApi.draft', () => {
  it('提交 POST 导出并返回已落盘的结果（不再返回下载 URL）', async () => {
    fetchMock.mockResolvedValueOnce(
      fakeResponse({
        headers: {
          'content-disposition': 'attachment; filename="导出测试歌.mid"',
        },
      }),
    )

    const result = await exportsApi.draft('dr_9', 'midi')

    expect(result.status).toBe('success')
    expect(result.format).toBe('midi')
    expect(result.filename).toBe('导出测试歌.mid')
    expect(result.download_url).toBeUndefined()
    expect(result.audio_url).toBeUndefined()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/music/drafts/dr_9/export')
    expect(JSON.parse(String(init.body))).toEqual({ format: 'midi' })
    expect(lastAnchor().download).toBe('导出测试歌.mid')
  })
})
