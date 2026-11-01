/**
 * MediaRecorder 录音封装 + 失败降级。
 *
 * 设计：
 * - 录音优先使用 MediaRecorder（webm/opus，后端自动 ffmpeg 转 wav）；
 * - 环境不支持、权限被拒或启动失败时返回 `RecorderFallback`（action=upload），
 *   UI 据此提示并允许用户改用手动上传文件，保证录制→编辑链路不中断；
 * - 依赖可注入（mediaDevices / MediaRecorder / now），便于 jsdom 单测。
 */

export type RecorderFallbackReason = 'unsupported' | 'permission-denied' | 'start-failed' | 'empty-record'

export interface RecorderFallback {
  action: 'upload'
  reason: RecorderFallbackReason
  message: string
}

export interface RecorderDeps {
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null
  recorderCtor?: typeof MediaRecorder | null
  now?: () => number
}

const FALLBACK_MESSAGES: Record<RecorderFallbackReason, string> = {
  unsupported: '当前环境不支持录音（MediaRecorder 不可用），请改用手动上传音频文件',
  'permission-denied': '麦克风权限被拒绝，请改用手动上传音频文件',
  'start-failed': '录音启动失败，请改用手动上传音频文件',
  'empty-record': '未采集到录音数据，请重试或改用手动上传音频文件',
}

export function recorderFallback(
  reason: RecorderFallbackReason,
  detail?: string,
): RecorderFallback {
  return {
    action: 'upload',
    reason,
    message: detail ? `${FALLBACK_MESSAGES[reason]}（${detail}）` : FALLBACK_MESSAGES[reason],
  }
}

export function isRecorderFallback(value: unknown): value is RecorderFallback {
  return Boolean(value) && typeof value === 'object' && (value as RecorderFallback).action === 'upload'
}

interface ResolvedRecorderDeps {
  mediaDevices: Pick<MediaDevices, 'getUserMedia'> | null
  recorderCtor: typeof MediaRecorder | null
  now: () => number
}

function resolveDeps(deps: RecorderDeps): ResolvedRecorderDeps {
  const recorderCtor =
    deps.recorderCtor !== undefined
      ? deps.recorderCtor
      : typeof MediaRecorder !== 'undefined'
        ? MediaRecorder
        : null
  const mediaDevices =
    deps.mediaDevices !== undefined
      ? deps.mediaDevices
      : typeof navigator !== 'undefined'
        ? navigator.mediaDevices ?? null
        : null
  const now = deps.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  return { mediaDevices, recorderCtor, now }
}

export function isRecorderSupported(deps: RecorderDeps = {}): boolean {
  const resolved = resolveDeps(deps)
  return Boolean(resolved.recorderCtor) && Boolean(resolved.mediaDevices?.getUserMedia)
}

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

export function pickRecorderMimeType(recorderCtor?: typeof MediaRecorder | null): string | undefined {
  if (!recorderCtor || typeof recorderCtor.isTypeSupported !== 'function') return undefined
  return MIME_CANDIDATES.find((mime) => recorderCtor.isTypeSupported(mime))
}

export function extensionForMimeType(mimeType: string): string {
  const mime = mimeType.toLowerCase()
  if (mime.includes('webm')) return '.webm'
  if (mime.includes('ogg') || mime.includes('opus')) return '.ogg'
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac')) return '.m4a'
  if (mime.includes('wav')) return '.wav'
  return '.webm'
}

export interface RecordedTake {
  blob: Blob
  file: File
  mimeType: string
  extension: string
  duration: number
}

/** 构造可上传的录音文件（纯函数，便于测试） */
export function buildRecordedTake(
  blob: Blob,
  mimeType: string,
  duration: number,
  timestamp = Date.now(),
): RecordedTake {
  const extension = extensionForMimeType(mimeType)
  const file = new File([blob], `recording_${timestamp}${extension}`, { type: mimeType })
  return { blob, file, mimeType, extension, duration: Math.max(0, duration) }
}

export interface RecorderSessionOptions extends RecorderDeps {}

/** 一次录音会话：start → stop 返回录音文件；失败由调用方转为上传降级 */
export class RecorderSession {
  private readonly deps: ResolvedRecorderDeps
  private readonly mimeType: string
  private recorder: MediaRecorder | null = null
  private stream: MediaStream | null = null
  private chunks: BlobPart[] = []
  private startedAt = 0
  private finished = false

  constructor(options: RecorderSessionOptions = {}) {
    this.deps = resolveDeps(options)
    this.mimeType = pickRecorderMimeType(this.deps.recorderCtor) ?? 'audio/webm'
  }

  get recording(): boolean {
    return this.recorder?.state === 'recording'
  }

  async start(): Promise<void> {
    if (!this.deps.recorderCtor || !this.deps.mediaDevices) {
      throw new Error('当前环境不支持录音')
    }
    this.stream = await this.deps.mediaDevices.getUserMedia({ audio: true })
    const ctor = this.deps.recorderCtor
    const options = pickRecorderMimeType(ctor) ? { mimeType: pickRecorderMimeType(ctor) } : undefined
    this.recorder = new ctor(this.stream, options)
    this.recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data)
    }
    this.startedAt = this.deps.now()
    this.finished = false
    this.recorder.start()
  }

  async stop(): Promise<RecordedTake | RecorderFallback> {
    const recorder = this.recorder
    if (!recorder || this.finished) return recorderFallback('empty-record')
    this.finished = true
    const duration = Math.max(0, (this.deps.now() - this.startedAt) / 1000)

    const stopped = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve()
      try {
        recorder.stop()
      } catch (error) {
        reject(error)
      }
    })

    try {
      await stopped
    } catch (error) {
      this.releaseTracks()
      return recorderFallback('start-failed', error instanceof Error ? error.message : undefined)
    }

    this.releaseTracks()
    const blob = new Blob(this.chunks, { type: this.mimeType })
    if (blob.size === 0) return recorderFallback('empty-record')
    return buildRecordedTake(blob, this.mimeType, duration)
  }

  /** 取消录音（不保留数据） */
  cancel(): void {
    try {
      this.recorder?.stop()
    } catch {
      // 忽略：取消路径不关心 recorder 状态机异常
    }
    this.releaseTracks()
    this.chunks = []
    this.recorder = null
    this.finished = true
  }

  private releaseTracks(): void {
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
  }
}

/** 尝试创建并启动录音会话；不可用时返回上传降级描述 */
export async function createRecorderSession(
  options: RecorderSessionOptions = {},
): Promise<RecorderSession | RecorderFallback> {
  if (!isRecorderSupported(options)) return recorderFallback('unsupported')
  const session = new RecorderSession(options)
  try {
    await session.start()
    return session
  } catch (error) {
    session.cancel()
    const name = error instanceof Error ? error.name : ''
    const reason: RecorderFallbackReason =
      name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'permission-denied' : 'start-failed'
    return recorderFallback(reason, error instanceof Error ? error.message : undefined)
  }
}
