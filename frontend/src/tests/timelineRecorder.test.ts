import { describe, expect, it, vi } from 'vitest'
import {
  RecorderSession,
  buildRecordedTake,
  createRecorderSession,
  extensionForMimeType,
  isRecorderFallback,
  isRecorderSupported,
  pickRecorderMimeType,
} from '@/features/timeline/recorder'

class FakeMediaRecorder {
  static isTypeSupported = (mime: string) => mime === 'audio/webm;codecs=opus'

  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((event: BlobEvent) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly options?: { mimeType?: string }
  private readonly empty: boolean

  constructor(_stream: unknown, options?: { mimeType?: string }, empty = false) {
    this.options = options
    this.empty = empty
  }

  start(): void {
    this.state = 'recording'
  }

  stop(): void {
    this.state = 'inactive'
    this.ondataavailable?.({
      data: new Blob(this.empty ? [] : ['voice'], {
        type: this.options?.mimeType ?? 'audio/webm',
      }),
    } as BlobEvent)
    this.onstop?.()
  }
}

function fakeStream(): MediaStream {
  return { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream
}

function fakeDevices(overrides: Partial<Pick<MediaDevices, 'getUserMedia'>> = {}) {
  return {
    getUserMedia: vi.fn(async () => fakeStream()),
    ...overrides,
  } as Pick<MediaDevices, 'getUserMedia'>
}

describe('录音能力探测与降级判定', () => {
  it('无 MediaRecorder 时判定不支持并给出上传降级', async () => {
    expect(isRecorderSupported({ recorderCtor: null, mediaDevices: fakeDevices() })).toBe(false)
    const result = await createRecorderSession({
      recorderCtor: null,
      mediaDevices: fakeDevices(),
    })
    expect(isRecorderFallback(result)).toBe(true)
    if (!isRecorderFallback(result)) throw new Error('expected fallback')
    expect(result.reason).toBe('unsupported')
    expect(result.message).toContain('手动上传')
  })

  it('麦克风权限被拒时降级为上传', async () => {
    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    const getUserMedia = vi.fn(async () => {
      throw denied
    })
    const result = await createRecorderSession({
      recorderCtor: FakeMediaRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices({ getUserMedia }),
    })
    expect(isRecorderFallback(result)).toBe(true)
    if (!isRecorderFallback(result)) throw new Error('expected fallback')
    expect(result.reason).toBe('permission-denied')
  })

  it('启动过程中非权限错误降级为 start-failed', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error('device busy')
    })
    const result = await createRecorderSession({
      recorderCtor: FakeMediaRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices({ getUserMedia }),
    })
    expect(isRecorderFallback(result)).toBe(true)
    if (!isRecorderFallback(result)) throw new Error('expected fallback')
    expect(result.reason).toBe('start-failed')
  })

  it('优先选择 opus/webm mime 并映射扩展名', () => {
    expect(pickRecorderMimeType(FakeMediaRecorder as unknown as typeof MediaRecorder)).toBe(
      'audio/webm;codecs=opus',
    )
    expect(extensionForMimeType('audio/webm;codecs=opus')).toBe('.webm')
    expect(extensionForMimeType('audio/ogg;codecs=opus')).toBe('.ogg')
    expect(extensionForMimeType('audio/mp4')).toBe('.m4a')
    expect(extensionForMimeType('audio/wav')).toBe('.wav')
    expect(extensionForMimeType('application/octet-stream')).toBe('.webm')
  })
})

describe('录音会话', () => {
  it('成功录制返回可上传 File（webm）', async () => {
    let clock = 0
    const now = () => {
      clock += 1000
      return clock
    }
    const session = await createRecorderSession({
      recorderCtor: FakeMediaRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
      now,
    })
    expect(isRecorderFallback(session)).toBe(false)
    if (isRecorderFallback(session)) throw new Error('expected session')

    const take = await session.stop()
    expect(isRecorderFallback(take)).toBe(false)
    if (isRecorderFallback(take)) throw new Error('expected take')
    expect(take.extension).toBe('.webm')
    expect(take.mimeType).toBe('audio/webm;codecs=opus')
    expect(take.file.type).toBe('audio/webm;codecs=opus')
    expect(take.file.name.endsWith('.webm')).toBe(true)
    expect(take.blob.size).toBeGreaterThan(0)
    expect(take.duration).toBeCloseTo(1)
  })

  it('空录音数据降级为上传', async () => {
    const EmptyRecorder = class extends FakeMediaRecorder {
      constructor(_stream: unknown, options?: { mimeType?: string }) {
        super(_stream, options, true)
      }
    }
    const session = new RecorderSession({
      recorderCtor: EmptyRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
    })
    await session.start()
    const take = await session.stop()
    expect(isRecorderFallback(take)).toBe(true)
    if (!isRecorderFallback(take)) throw new Error('expected fallback')
    expect(take.reason).toBe('empty-record')
  })

  it('重复 stop 返回空录音降级（不抛出）', async () => {
    const session = new RecorderSession({
      recorderCtor: FakeMediaRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
    })
    await session.start()
    const first = await session.stop()
    expect(isRecorderFallback(first)).toBe(false)
    const second = await session.stop()
    expect(isRecorderFallback(second)).toBe(true)
  })
})

describe('buildRecordedTake', () => {
  it('构造带时间戳与扩展名的上传文件', () => {
    const blob = new Blob(['audio'], { type: 'audio/webm' })
    const take = buildRecordedTake(blob, 'audio/webm', 2.4, 1761000000000)
    expect(take.extension).toBe('.webm')
    expect(take.file.name).toBe('recording_1761000000000.webm')
    expect(take.duration).toBe(2.4)
    expect(take.file.size).toBe(blob.size)
  })
})

/** stop() 既不回调 onstop 也不回调 onerror（模拟设备被拔出） */
class SilentStopRecorder extends FakeMediaRecorder {
  constructor(_stream: unknown, options?: { mimeType?: string }) {
    super(_stream, options)
  }

  stop(): void {
    this.state = 'inactive'
  }
}

/** stop() 只上报 onerror，不回调 onstop，但已有数据分片 */
class ErrorOnlyRecorder extends FakeMediaRecorder {
  stop(): void {
    this.state = 'inactive'
    this.ondataavailable?.({
      data: new Blob(['voice'], { type: 'audio/webm' }),
    } as BlobEvent)
    this.onerror?.()
  }
}

describe('#43 停止录音的四路兜底结算', () => {
  it('onstop 不触发时按超时结算，并保留已采集数据', async () => {
    const session = new RecorderSession({
      recorderCtor: SilentStopRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
      stopTimeoutMs: 20,
    })
    await session.start()

    // 手动塞入一片数据，模拟超时前已采集到内容
    const recorder = (session as unknown as { recorder: { ondataavailable?: (event: BlobEvent) => void } })
      .recorder
    recorder.ondataavailable?.({ data: new Blob(['voice'], { type: 'audio/webm' }) } as BlobEvent)

    const take = await session.stop()
    expect(isRecorderFallback(take)).toBe(false)
    if (isRecorderFallback(take)) throw new Error('expected take')
    expect(take.blob.size).toBeGreaterThan(0)
  })

  it('超时且无数据时降级为可读错误，且不会永久挂起', async () => {
    const session = new RecorderSession({
      recorderCtor: SilentStopRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
      stopTimeoutMs: 20,
    })
    await session.start()

    const started = Date.now()
    const result = await session.stop()
    expect(Date.now() - started).toBeLessThan(2000)
    expect(isRecorderFallback(result)).toBe(true)
    if (!isRecorderFallback(result)) throw new Error('expected fallback')
    expect(result.reason).toBe('start-failed')
    expect(result.message).toContain('超时')
  })

  it('onerror 时不丢已采集数据', async () => {
    const session = new RecorderSession({
      recorderCtor: ErrorOnlyRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
      stopTimeoutMs: 1000,
    })
    await session.start()

    const take = await session.stop()
    expect(isRecorderFallback(take)).toBe(false)
    if (isRecorderFallback(take)) throw new Error('expected take')
    expect(take.blob.size).toBeGreaterThan(0)
  })

  it('结算后会话回到终态：可重试且不重复出片', async () => {
    const session = new RecorderSession({
      recorderCtor: SilentStopRecorder as unknown as typeof MediaRecorder,
      mediaDevices: fakeDevices(),
      stopTimeoutMs: 20,
    })
    await session.start()
    await session.stop()
    expect(session.recording).toBe(false)
    const second = await session.stop()
    expect(isRecorderFallback(second)).toBe(true)
  })
})
