/**
 * 音频库数据归一化（T8）。
 *
 * 后端 GET /api/audio-files/{category} 返回
 * `{status, category, files: [{category, name, size, mtime, url}]}`；
 * 基座 DTO 早期按 `audio_url/modified` 命名。此处同时兼容两种字段，
 * 使页面在真实后端与 Mock 层下行为一致，避免把契约漂移带进 UI。
 */
import type { AudioCategory } from '@/api/types'

export const AUDIO_CATEGORIES: readonly AudioCategory[] = [
  'songs',
  'svc-results',
  'duet',
  'projects',
]

export interface AudioFileView {
  name: string
  category: AudioCategory
  size?: number
  mtime?: string
  url: string
}

export interface PeaksView {
  peaks: number[]
  duration?: number
  cached?: boolean
}

export function isAudioCategory(value: unknown): value is AudioCategory {
  return typeof value === 'string' && (AUDIO_CATEGORIES as readonly string[]).includes(value)
}

/** 相对文件名按路径段编码（保留 `/`，兼容 `songs/<id>/final.wav`）。 */
export function encodeAudioPath(name: string): string {
  return name
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function toIsoString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString()
  }
  return undefined
}

export function normalizeAudioFileList(
  payload: unknown,
  fallbackCategory: AudioCategory,
): AudioFileView[] {
  const record = asRecord(payload)
  const category = isAudioCategory(record.category) ? record.category : fallbackCategory
  const rawFiles = Array.isArray(record.files) ? record.files : []
  const files: AudioFileView[] = []
  for (const item of rawFiles) {
    const entry = asRecord(item)
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!name) continue
    const categoryValue = isAudioCategory(entry.category) ? entry.category : category
    const url =
      (typeof entry.url === 'string' && entry.url) ||
      (typeof entry.audio_url === 'string' && entry.audio_url) ||
      `/api/audio-files/${encodeURIComponent(categoryValue)}/${encodeAudioPath(name)}`
    files.push({
      name,
      category: categoryValue,
      size: typeof entry.size === 'number' ? entry.size : undefined,
      mtime: toIsoString(entry.mtime ?? entry.modified),
      url,
    })
  }
  return files
}

export function normalizePeaks(payload: unknown): PeaksView {
  if (Array.isArray(payload)) {
    return {
      peaks: payload.filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value),
      ),
    }
  }
  const record = asRecord(payload)
  const raw = record.peaks ?? record.data ?? record.values
  const peaks = Array.isArray(raw)
    ? raw.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    : []
  return {
    peaks,
    duration: typeof record.duration === 'number' ? record.duration : undefined,
    cached: typeof record.cached === 'boolean' ? record.cached : undefined,
  }
}

/** 歌曲类音频文件名形如 `<song_id>/final.wav`，取首段作为歌曲 ID。 */
export function songIdFromAudioName(name: string): string | null {
  const [first] = name.split('/')
  return first && first.trim() ? first : null
}

export function formatBytes(value?: number): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
