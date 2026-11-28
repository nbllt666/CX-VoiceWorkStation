/**
 * 导出 API（T12 后端落地端点）。
 *
 * - 歌曲：`GET /api/music/songs/{id}/export?format=wav|midi|musicxml|mp3`（二进制附件流，直链下载）
 * - 草稿：`POST /api/music/drafts/{id}/export`（body: `{format}`），响应同样是**二进制附件流**，
 *   不是「下载信息 JSON」——因此必须 fetch → blob → `<a download>` 落盘，
 *   不能走 `http.post`（它按 JSON 反序列化，必然解析失败）。
 * - MP3 仅在服务端 ffmpeg 可用时暴露（前端条件显示）。
 *
 * 说明：下载走原生 `fetch` 而不是 `api/http`，因为 http 层只处理 JSON 且 Mock 层也只模拟 JSON；
 * 导出是真实文件流，Mock 模式下会直接落到真实网络（失败即为可读错误提示）。
 */
import { ApiError, apiUrl } from './http'
import type { ExportFormat } from './types'

/** 各格式下载缺省后缀（与后端 `_SUFFIX` 一致） */
const EXPORT_SUFFIX: Record<ExportFormat, string> = {
  midi: '.mid',
  musicxml: '.musicxml',
  wav: '.wav',
  mp3: '.mp3',
}

/** 草稿可直接导出的格式：草稿不含音频，wav/mp3 需要已完成的合成任务 */
export const DRAFT_EXPORT_FORMATS: ExportFormat[] = ['midi', 'musicxml']

const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000

/**
 * 解析 `Content-Disposition` 里的文件名。
 *
 * 优先 RFC 5987 的 `filename*=UTF-8''%E4%B8%AD...`（后端为中文歌名使用该形式），
 * 其次回退 `filename="..."`；两者都没有或解码失败返回 `null`（调用方用默认名兜底）。
 */
export function parseContentDispositionFilename(
  header: string | null | undefined,
): string | null {
  if (!header) return null

  const extended = /filename\*\s*=\s*([^;]+)/i.exec(header)
  if (extended) {
    const raw = extended[1].trim().replace(/^["']+/, '').replace(/["']+$/, '')
    const encoded = raw.includes("''") ? raw.slice(raw.indexOf("''") + 2) : raw
    try {
      const decoded = decodeURIComponent(encoded).trim()
      if (decoded) return decoded
    } catch {
      // 非法百分号编码 → 回退到 filename
    }
  }

  const plain = /filename\s*=\s*([^;]+)/i.exec(header)
  if (plain) {
    const decoded = plain[1]
      .trim()
      .replace(/^["']+/, '')
      .replace(/["']+$/, '')
      .trim()
    if (decoded) return decoded
  }

  return null
}

/** 把 blob 交给浏览器落盘：object URL + 临时 `<a download>`，随后释放 object URL */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return
  }
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    // 延后一拍再释放：部分浏览器在 click 同步期间取消下载会导致文件为空
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
    } else {
      URL.revokeObjectURL(objectUrl)
    }
  }
}

export interface DownloadAttachmentOptions {
  url: string
  method?: 'GET' | 'POST'
  /** JSON 请求体（POST 使用） */
  body?: unknown
  /** 响应无 `Content-Disposition` 时使用的文件名 */
  fallbackFilename: string
  timeoutMs?: number
  signal?: AbortSignal
}

async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `导出失败（HTTP ${response.status}）`
  try {
    const raw = await response.text()
    if (!raw) return fallback
    try {
      const data: unknown = JSON.parse(raw)
      if (typeof data === 'string' && data.trim()) return data
      if (data && typeof data === 'object') {
        const detail = (data as Record<string, unknown>).detail
        if (typeof detail === 'string' && detail.trim()) return detail
        if (Array.isArray(detail)) return detail.map((item) => String(item)).join('; ')
      }
    } catch {
      return raw.slice(0, 200)
    }
  } catch {
    // 读 body 失败：保持兜底文案
  }
  return fallback
}

/**
 * 下载二进制附件端点并触发落盘，返回实际使用的文件名。
 *
 * - 非 2xx：解析后端 JSON `detail` 转成 `ApiError`（保持 `isApiError` 判断体系）
 * - 空 body：视为导出失败
 */
export async function downloadAttachment(
  options: DownloadAttachmentOptions,
): Promise<string> {
  const method = options.method ?? 'GET'
  const url = apiUrl(options.url)
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS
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

  const headers: Record<string, string> = { Accept: 'application/octet-stream' }
  let body: BodyInit | undefined
  if (options.body !== undefined && method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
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
        message: `导出超时（>${Math.round(timeoutMs / 1000)}s）`,
        method,
        url,
      })
    }
    if (options.signal?.aborted || controller.signal.aborted) {
      throw new ApiError({ status: 0, code: 'ABORTED', message: '导出已取消', method, url })
    }
    throw new ApiError({
      status: 0,
      code: 'NETWORK',
      message: error instanceof Error ? error.message : '网络请求失败',
      method,
      url,
    })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', externalAbort)
  }

  if (!response.ok) {
    throw new ApiError({
      status: response.status,
      code: 'HTTP_ERROR',
      message: await readErrorMessage(response),
      method,
      url,
    })
  }

  const blob = await response.blob()
  if (!blob.size) {
    throw new ApiError({
      status: response.status,
      code: 'PARSE_ERROR',
      message: '导出失败：服务端返回了空文件',
      method,
      url,
    })
  }
  const filename =
    parseContentDispositionFilename(response.headers.get('content-disposition')) ??
    options.fallbackFilename
  triggerBlobDownload(blob, filename)
  return filename
}

/** 草稿导出结果：文件已由 `downloadAttachment` 直接落盘 */
export interface DraftExportOutcome {
  status: 'success'
  format: ExportFormat
  /** 实际落盘文件名（`Content-Disposition` 解析，失败时为默认名） */
  filename: string
  /**
   * @deprecated 下载已在 `draft()` 内触发，恒为 `undefined`。
   * 字段仅为兼容既有调用点（其仍在读 `download_url`）而保留，调用点收敛后应删除。
   */
  download_url?: undefined
  /**
   * @deprecated 同 `download_url`，恒为 `undefined`。
   */
  audio_url?: undefined
}

export const exportsApi = {
  /** 歌曲导出直链（WAV/MIDI/MusicXML/MP3 二进制响应） */
  songUrl(songId: string, format: ExportFormat): string {
    return `/api/music/songs/${encodeURIComponent(songId)}/export?format=${format}`
  },

  /**
   * 草稿导出（仅 MIDI / MusicXML）：后端返回二进制附件流，这里 fetch → blob → `<a download>` 落盘。
   *
   * 草稿 wav/mp3 后端必然 400（草稿不含音频），文案会经 `ApiError.message` 呈现给用户。
   */
  async draft(draftId: string, format: ExportFormat): Promise<DraftExportOutcome> {
    const filename = await downloadAttachment({
      url: `/api/music/drafts/${encodeURIComponent(draftId)}/export`,
      method: 'POST',
      body: { format },
      fallbackFilename: `draft-${draftId}${EXPORT_SUFFIX[format]}`,
    })
    return { status: 'success', format, filename }
  },

  /** 触发浏览器下载（歌曲导出为 GET 二进制流） */
  triggerSongDownload(songId: string, format: ExportFormat): void {
    if (typeof window === 'undefined') return
    window.open(apiUrl(exportsApi.songUrl(songId, format)), '_blank', 'noopener')
  },

  /** MP3 是否可用由后端 ffmpeg 探测决定；未知时按不可用处理 */
  mp3Available(status: { audio?: { mp3?: boolean } } | null | undefined): boolean {
    return Boolean(status?.audio?.mp3)
  },
}
