import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  downloadAttachment,
  exportsApi,
  parseContentDispositionFilename,
  triggerBlobDownload,
} from '@/api/exports'
import { ApiError } from '@/api/http'
import { handleMockRequest } from '@/api/mock/handler'
import type { CommandResult } from '@/api/types'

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
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  // 真实网络路径的用例显式关闭 Mock（setup.ts 默认 VITE_MOCK=1）
  vi.stubEnv('VITE_MOCK', '0')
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

/**
 * 14#A-1：MP3 可用性必须按真实 `/api/settings/status` 形状推导。
 *
 * 后端 `workstation/api/protocol_status.py` 的 `/api/settings/status` **没有** `audio` 段，
 * 真实判据是 `external_paths.ffmpeg_path.exists`（与 `exports.ffmpeg_available()` 同口径）。
 * 旧实现只读 `status.audio.mp3` → 恒 false → MP3 导出按钮永不出现。
 */
describe('exportsApi.mp3Available（14#A-1）', () => {
  it('真实端点形状：external_paths.ffmpeg_path.exists 决定可用', () => {
    expect(
      exportsApi.mp3Available({
        external_paths: { ffmpeg_path: { path: 'tools/ffmpeg/bin/ffmpeg.exe', exists: true } },
      }),
    ).toBe(true)
    expect(
      exportsApi.mp3Available({
        external_paths: { ffmpeg_path: { path: 'tools/ffmpeg/bin/ffmpeg.exe', exists: false } },
      }),
    ).toBe(false)
  })

  it('兼容早期/Mock 形状 audio.mp3 与数组形态 external_paths', () => {
    expect(exportsApi.mp3Available({ audio: { mp3: true } })).toBe(true)
    expect(exportsApi.mp3Available({ audio: { mp3: false } })).toBe(false)
    expect(
      exportsApi.mp3Available({
        external_paths: [{ name: 'ffmpeg_path', path: 'tools/ffmpeg/bin/ffmpeg.exe', reachable: true }],
      }),
    ).toBe(true)
    expect(
      exportsApi.mp3Available({
        external_paths: [{ key: 'ffmpeg_path', path: 'tools/ffmpeg/bin/ffmpeg.exe', exists: false }],
      }),
    ).toBe(false)
  })

  it('字段缺失/未知时按不可用处理，不误报可导出', () => {
    expect(exportsApi.mp3Available(undefined)).toBe(false)
    expect(exportsApi.mp3Available(null)).toBe(false)
    expect(exportsApi.mp3Available({})).toBe(false)
    expect(
      exportsApi.mp3Available({ external_paths: { demucs_engine_dir: { exists: true } } }),
    ).toBe(false)
  })
})

/**
 * Mock 模式（VITE_MOCK=1）的导出链路：没有真实后端，必须由 Mock 的二进制分支
 * 产出同形 Blob，否则导出在 Mock/E2E 下必然 404（P0-2 残余）。
 */
describe('Mock 模式草稿导出（P0-2）', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_MOCK', '1')
    fetchMock.mockClear()
  })

  async function seedDraft(title: string): Promise<string> {
    const created = await handleMockRequest<CommandResult>('POST', '/api/music/drafts', {
      score: { title, bpm: 120, melody: [{ pitch: 'C4', beats: 4, lyric: '' }], chords: [] },
    })
    expect(created.success).toBe(true)
    return created.draft_id as string
  }

  /** jsdom 的 Blob 无 arrayBuffer()/text()：用 FileReader 读取 */
  function readBlob(blob: Blob, as: 'text' | 'buffer'): Promise<string | ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as string | ArrayBuffer)
      reader.onerror = () => reject(reader.error)
      if (as === 'text') reader.readAsText(blob)
      else reader.readAsArrayBuffer(blob)
    })
  }

  it('MIDI 导出返回 audio/midi Blob 并落盘（不再走真实网络）', async () => {
    const draftId = await seedDraft('Mock 导出 MIDI')
    const result = await exportsApi.draft(draftId, 'midi')

    expect(result.status).toBe('success')
    expect(result.filename).toBe(`draft-${draftId}.mid`)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0][0] as Blob
    expect(blob.type).toBe('audio/midi')
    expect(blob.size).toBeGreaterThan(0)
    // 最小合法 SMF：以 MThd 魔数开头
    const bytes = new Uint8Array((await readBlob(blob, 'buffer')) as ArrayBuffer)
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x4d, 0x54, 0x68, 0x64])
    expect(lastAnchor().download).toBe(`draft-${draftId}.mid`)
  })

  it('MusicXML 导出返回 XML 内容与正确 Content-Type', async () => {
    const draftId = await seedDraft('Mock 导出 XML')
    const result = await exportsApi.draft(draftId, 'musicxml')

    expect(result.filename).toBe(`draft-${draftId}.musicxml`)
    const blob = createObjectURL.mock.calls[0][0] as Blob
    expect(blob.type).toBe('application/vnd.recordare.musicxml+xml')
    expect(String(await readBlob(blob, 'text'))).toContain('<score-partwise')
  })

  it('草稿不支持的 wav 导出按后端语义抛 400（含可读文案）', async () => {
    const draftId = await seedDraft('Mock 导出 WAV')
    await expect(exportsApi.draft(draftId, 'wav')).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: expect.stringContaining('草稿不含音频'),
    })
    expect(clickSpy).not.toHaveBeenCalled()
  })

  it('不存在的草稿导出抛 404', async () => {
    await expect(exportsApi.draft('mock-draft-missing', 'midi')).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
    })
  })
})
