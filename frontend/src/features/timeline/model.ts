/**
 * 时间线纯模型：几何计算、剪辑参数、吸附对齐与 PUT 载荷。
 *
 * 全部为纯函数，便于单测；不依赖 React / DOM / 网络。
 * 时间线语义与 workstation/audio/timeline_mixer.py 对齐：
 * - 片段时长 = trim_out - trim_in；时间线终点 = start + 时长
 * - 有效增益 = track.gain × clip.gain
 * - 淡入/淡出作用于片段内部，超出片段长度时截断
 * - 存在任一 solo 轨时仅混 solo 轨；muted 轨不参与
 */
import type {
  AudioProject,
  ClipPatch,
  ProjectSummary,
  ProjectUpdatePayload,
  SelectedClipRef,
  TimelineAsset,
  TimelineClip,
  TimelineTrack,
  TimelineTrackType,
} from './types'

export const MIN_CLIP_DURATION = 0.05
export const DEFAULT_ZOOM = 60
export const MIN_ZOOM = 16
export const MAX_ZOOM = 320
/** 拖拽吸附像素阈值（按当前缩放换算成秒） */
export const SNAP_PIXELS = 8

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function roundSeconds(value: number, precision = 3): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** precision
  return Math.round(value * factor) / factor
}

/** 片段有效时长（秒，非负） */
export function clipDuration(clip: Pick<TimelineClip, 'trim_in' | 'trim_out'>): number {
  return Math.max(0, roundSeconds(clip.trim_out - clip.trim_in))
}

/** 片段在时间线上的终点（秒） */
export function clipEnd(clip: Pick<TimelineClip, 'start' | 'trim_in' | 'trim_out'>): number {
  return roundSeconds(Math.max(0, clip.start) + clipDuration(clip))
}

/** 轨道是否参与混音（solo 优先于 muted） */
export function isTrackAudible(track: TimelineTrack, tracks: TimelineTrack[]): boolean {
  const soloActive = tracks.some((item) => item.solo)
  return soloActive ? track.solo : !track.muted
}

/** 有效增益 = 轨增益 × 片段增益 */
export function effectiveGain(track: Pick<TimelineTrack, 'gain'>, clip: Pick<TimelineClip, 'gain'>): number {
  return Math.max(0, track.gain) * Math.max(0, clip.gain)
}

/**
 * 片段时间偏移 t（0..时长）处的淡入淡出包络（线性，0..1）。
 * 淡入淡出重叠时取两者较小值，与后端 `_fade_envelope` 语义一致。
 */
export function fadeGainAt(clip: TimelineClip, offset: number): number {
  const duration = clipDuration(clip)
  if (duration <= 0) return 0
  const position = clamp(offset, 0, duration)
  let factor = 1
  if (clip.fade_in > 0) factor = Math.min(factor, position / clip.fade_in)
  if (clip.fade_out > 0) factor = Math.min(factor, (duration - position) / clip.fade_out)
  return clamp(factor, 0, 1)
}

export interface FadePoint {
  time: number
  value: number
}

/** 淡入淡出自动化断点（供 Web Audio linearRamp 使用） */
export function fadeAutomationPoints(clip: TimelineClip): FadePoint[] {
  const duration = clipDuration(clip)
  const times = [0]
  if (clip.fade_in > 0) times.push(clamp(clip.fade_in, 0, duration))
  if (clip.fade_out > 0) times.push(clamp(duration - clip.fade_out, 0, duration))
  times.push(duration)
  const unique = [...new Set(times.map((time) => roundSeconds(time)))]
  return unique
    .filter((time) => time >= 0 && time <= duration)
    .sort((left, right) => left - right)
    .map((time) => ({ time, value: fadeGainAt(clip, time) }))
}

/**
 * 拖动片段某一边缘以实现修剪。
 *
 * - start 边缘：trim_in 与时间线 start 同步移动，保持素材内容在时间线原位不动；
 * - end 边缘：仅调整 trim_out，受素材总时长约束；
 * - 两侧均保证片段时长 ≥ MIN_CLIP_DURATION。
 */
export function trimClipEdge(
  clip: TimelineClip,
  edge: 'start' | 'end',
  deltaSeconds: number,
  assetDuration = Number.POSITIVE_INFINITY,
): TimelineClip {
  if (edge === 'start') {
    const upperTrimIn = Math.max(0, clip.trim_out - MIN_CLIP_DURATION)
    const nextTrimIn = roundSeconds(clamp(clip.trim_in + deltaSeconds, 0, upperTrimIn))
    const actualDelta = nextTrimIn - clip.trim_in
    return {
      ...clip,
      trim_in: nextTrimIn,
      start: roundSeconds(Math.max(0, clip.start + actualDelta)),
    }
  }

  const lowerTrimOut = clip.trim_in + MIN_CLIP_DURATION
  const upperTrimOut = Math.max(lowerTrimOut, assetDuration)
  const nextTrimOut = roundSeconds(clamp(clip.trim_out + deltaSeconds, lowerTrimOut, upperTrimOut))
  return { ...clip, trim_out: nextTrimOut }
}

/** 在时间线时刻 at 处切割片段；落在片段端点附近（< MIN_CLIP_DURATION）时返回 null */
export function splitClip(clip: TimelineClip, at: number, newId: string): [TimelineClip, TimelineClip] | null {
  const offset = roundSeconds(at - clip.start)
  const duration = clipDuration(clip)
  if (offset < MIN_CLIP_DURATION || duration - offset < MIN_CLIP_DURATION) return null
  const cutTrim = roundSeconds(clip.trim_in + offset)
  return [
    { ...clip, trim_out: cutTrim },
    { ...clip, id: newId, start: roundSeconds(at), trim_in: cutTrim },
  ]
}

/** 吸附到最近的候选时间点（阈值内）；返回值为秒（3 位小数） */
export function snapTime(value: number, targets: number[], thresholdSeconds: number): number {
  if (thresholdSeconds <= 0 || targets.length === 0) return roundSeconds(Math.max(0, value))
  let best = value
  let bestDistance = Number.POSITIVE_INFINITY
  targets.forEach((target) => {
    if (!Number.isFinite(target)) return
    const distance = Math.abs(value - target)
    if (distance <= thresholdSeconds && distance <= bestDistance) {
      best = target
      bestDistance = distance
    }
  })
  return roundSeconds(Math.max(0, best))
}

/** 收集吸附目标：所有片段起点/终点 + 额外候选（如播放头） */
export function collectSnapTargets(
  tracks: TimelineTrack[],
  excludeClipId?: string,
  extras: number[] = [],
): number[] {
  const targets = new Set<number>([0, ...extras.filter((value) => Number.isFinite(value))])
  tracks.forEach((track) => {
    track.clips.forEach((clip) => {
      if (clip.id === excludeClipId) return
      targets.add(roundSeconds(clip.start))
      targets.add(clipEnd(clip))
    })
  })
  return [...targets].sort((left, right) => left - right)
}

/** 水平拖动片段：start 非负并吸附 */
export function moveClip(
  clip: TimelineClip,
  desiredStart: number,
  targets: number[],
  thresholdSeconds: number,
): TimelineClip {
  return { ...clip, start: snapTime(desiredStart, targets, thresholdSeconds) }
}

/** 不可变更新单轨 */
export function patchTrackInTracks(
  tracks: TimelineTrack[],
  trackId: string,
  patch: Partial<Omit<TimelineTrack, 'id' | 'clips'>>,
): TimelineTrack[] {
  return tracks.map((track) => (track.id === trackId ? { ...track, ...patch } : track))
}

/** 不可变更新片段 */
export function patchClipInTracks(
  tracks: TimelineTrack[],
  trackId: string,
  clipId: string,
  patch: ClipPatch,
): TimelineTrack[] {
  return tracks.map((track) => {
    if (track.id !== trackId) return track
    return {
      ...track,
      clips: track.clips.map((clip) => (clip.id === clipId ? { ...clip, ...patch } : clip)),
    }
  })
}

/** 不可变移除片段 */
export function removeClipFromTracks(
  tracks: TimelineTrack[],
  trackId: string,
  clipId: string,
): TimelineTrack[] {
  return tracks.map((track) =>
    track.id === trackId ? { ...track, clips: track.clips.filter((clip) => clip.id !== clipId) } : track,
  )
}

/** 向轨道追加片段（按 start 升序） */
export function appendClipToTrack(
  tracks: TimelineTrack[],
  trackId: string,
  clip: TimelineClip,
): TimelineTrack[] {
  return tracks.map((track) =>
    track.id === trackId
      ? { ...track, clips: [...track.clips, clip].sort((left, right) => left.start - right.start) }
      : track,
  )
}

/** 时间线总时长（所有片段终点最大值） */
export function timelineDuration(tracks: TimelineTrack[]): number {
  let end = 0
  tracks.forEach((track) => {
    track.clips.forEach((clip) => {
      end = Math.max(end, clipEnd(clip))
    })
  })
  return roundSeconds(end)
}

/** 素材查找 */
export function findAsset(project: AudioProject, assetId: string): TimelineAsset | null {
  return project.assets.find((asset) => asset.id === assetId) ?? null
}

/** 片段查找（轨道 + 片段 id） */
export function findClip(
  project: AudioProject,
  ref: SelectedClipRef,
): { track: TimelineTrack; clip: TimelineClip } | null {
  const track = project.tracks.find((item) => item.id === ref.trackId)
  if (!track) return null
  const clip = track.clips.find((item) => item.id === ref.clipId)
  return clip ? { track, clip } : null
}

/** 由素材创建片段（默认从 0 裁到素材末尾） */
export function createClipFromAsset(
  asset: TimelineAsset,
  start: number,
  id: string,
  trackGain = 1,
  fade = 0,
): TimelineClip {
  const safeStart = roundSeconds(Math.max(0, start))
  const duration = roundSeconds(Math.max(MIN_CLIP_DURATION, asset.duration))
  return {
    id,
    asset_id: asset.id,
    start: safeStart,
    trim_in: 0,
    trim_out: duration,
    gain: Math.max(0, trackGain),
    fade_in: Math.max(0, Math.min(fade, duration / 2)),
    fade_out: Math.max(0, Math.min(fade, duration / 2)),
  }
}

/** 对素材没有 trim 记录的旧片段做一次归一化（防御异常数据） */
export function normalizeClip(clip: TimelineClip, assetDuration: number): TimelineClip {
  const upper = Number.isFinite(assetDuration) ? Math.max(0, assetDuration) : Number.POSITIVE_INFINITY
  const trimIn = clamp(clip.trim_in, 0, Math.max(0, upper - MIN_CLIP_DURATION))
  const trimOut = clamp(clip.trim_out, trimIn + MIN_CLIP_DURATION, Math.max(trimIn + MIN_CLIP_DURATION, upper))
  return {
    ...clip,
    start: roundSeconds(Math.max(0, clip.start)),
    trim_in: roundSeconds(trimIn),
    trim_out: roundSeconds(trimOut),
    gain: Math.max(0, clip.gain),
    fade_in: Math.max(0, clip.fade_in),
    fade_out: Math.max(0, clip.fade_out),
  }
}

/**
 * 波形峰值切片：按素材总时长与 [trimIn, trimOut) 选取对应区段，
 * 再降采样到 count 个点（用于片段内静态波形）。
 */
export function slicePeaks(
  peaks: number[],
  assetDuration: number,
  trimIn: number,
  trimOut: number,
  count = 64,
): number[] {
  if (!peaks.length || count <= 0) return []
  const total = Number.isFinite(assetDuration) && assetDuration > 0 ? assetDuration : peaks.length
  const ratioStart = clamp(trimIn / total, 0, 1)
  const ratioEnd = clamp(trimOut / total, ratioStart, 1)
  const startIndex = Math.floor(ratioStart * peaks.length)
  const endIndex = Math.max(startIndex + 1, Math.floor(ratioEnd * peaks.length))
  const segment = peaks.slice(startIndex, endIndex)
  if (segment.length <= count) return segment
  const step = segment.length / count
  return Array.from({ length: count }, (_, index) => segment[Math.min(segment.length - 1, Math.floor(index * step))])
}

/** 标尺刻度间隔（秒），保证每格 ≥ 56px */
export function timeStepForZoom(pixelsPerSecond: number): number {
  const candidates = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]
  const minimumPixels = 56
  return candidates.find((step) => step * pixelsPerSecond >= minimumPixels) ?? candidates[candidates.length - 1]
}

/** mm:ss.d 时间码 */
export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, seconds)
  const minutes = Math.floor(safe / 60)
  const rest = safe - minutes * 60
  const whole = Math.floor(rest)
  const tenths = Math.floor((rest - whole) * 10)
  return `${minutes}:${String(whole).padStart(2, '0')}.${tenths}`
}

/** 生成轨道 id（基于已有轨道避免冲突） */
export function nextTrackId(tracks: TimelineTrack[], type: TimelineTrackType): string {
  const prefix = `track_${type}_`
  let index = 1
  while (tracks.some((track) => track.id === `${prefix}${index}`)) index += 1
  return `${prefix}${index}`
}

/** 生成片段 id（基于已有片段避免冲突） */
export function nextClipId(tracks: TimelineTrack[]): string {
  const existing = new Set<string>()
  tracks.forEach((track) => track.clips.forEach((clip) => existing.add(clip.id)))
  let index = 1
  while (existing.has(`clip_${index}`)) index += 1
  return `clip_${index}`
}

/** PUT /api/projects/{id} 载荷：只发送契约允许的可写字段 */
export function buildProjectPutPayload(project: AudioProject): ProjectUpdatePayload {
  return {
    title: project.title,
    sample_rate: project.sample_rate,
    tracks: project.tracks,
    assets: project.assets,
  }
}

/** 由完整工程生成列表摘要（新建工程后本地插入列表） */
export function deriveProjectSummary(project: AudioProject): ProjectSummary {
  return {
    id: project.id,
    title: project.title,
    sample_rate: project.sample_rate,
    created_at: project.created_at,
    updated_at: project.updated_at,
    track_count: project.tracks.length,
    asset_count: project.assets.length,
  }
}

/** 拖拽吸附阈值（像素 → 秒） */
export function snapThreshold(pixelsPerSecond: number): number {
  return SNAP_PIXELS / Math.max(1, pixelsPerSecond)
}
