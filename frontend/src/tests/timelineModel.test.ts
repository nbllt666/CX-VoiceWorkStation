import { describe, expect, it } from 'vitest'
import type { AudioProject, TimelineClip, TimelineTrack } from '@/features/timeline/types'
import {
  buildProjectPutPayload,
  clipDuration,
  clipEnd,
  collectSnapTargets,
  createClipFromAsset,
  effectiveGain,
  fadeAutomationPoints,
  fadeGainAt,
  formatTimecode,
  isTrackAudible,
  moveClip,
  normalizeClip,
  slicePeaks,
  snapTime,
  splitClip,
  timeStepForZoom,
  timelineDuration,
  trimClipEdge,
} from '@/features/timeline/model'

const asset = {
  id: 'asset_1',
  filename: 'vox.wav',
  path: 'assets/asset_1.wav',
  duration: 10,
  sample_rate: 44100,
  channels: 2,
}

function makeClip(overrides: Partial<TimelineClip> = {}): TimelineClip {
  return {
    id: 'clip_1',
    asset_id: 'asset_1',
    start: 2,
    trim_in: 1,
    trim_out: 5,
    gain: 1,
    fade_in: 0.5,
    fade_out: 1,
    ...overrides,
  }
}

function makeTrack(overrides: Partial<TimelineTrack> = {}): TimelineTrack {
  return {
    id: 'track_audio_1',
    name: '音频轨 1',
    type: 'audio',
    muted: false,
    solo: false,
    gain: 1,
    clips: [makeClip()],
    ...overrides,
  }
}

function makeProject(tracks: TimelineTrack[]): AudioProject {
  return {
    id: 'proj_1',
    title: '测试工程',
    sample_rate: 44100,
    created_at: '2026-11-01T00:00:00+08:00',
    updated_at: '2026-11-01T00:00:00+08:00',
    tracks,
    assets: [asset],
  }
}

describe('时间线几何', () => {
  it('按 trim 计算片段时长/终点与工程总时长', () => {
    const clip = makeClip()
    expect(clipDuration(clip)).toBe(4)
    expect(clipEnd(clip)).toBe(6)

    const project = makeProject([
      makeTrack({ clips: [makeClip(), makeClip({ id: 'clip_2', start: 8, trim_in: 0, trim_out: 3 })] }),
      makeTrack({
        id: 'track_score_1',
        name: '谱面轨 1',
        type: 'score',
        clips: [makeClip({ id: 'clip_3', start: 4, trim_in: 0, trim_out: 5 })],
      }),
    ])
    expect(timelineDuration(project.tracks)).toBe(11)
    expect(timelineDuration([])).toBe(0)
  })

  it('有效增益 = 轨增益 × 片段增益', () => {
    expect(effectiveGain({ gain: 0.5 }, { gain: 0.8 })).toBeCloseTo(0.4)
    expect(effectiveGain({ gain: -1 }, { gain: 0.5 })).toBe(0)
  })

  it('静音/独奏优先级：任一 solo 存在时仅 solo 轨可听', () => {
    const tracks = [
      makeTrack({ id: 'a', solo: false }),
      makeTrack({ id: 'b', solo: true, muted: true }),
    ]
    expect(isTrackAudible(tracks[0], tracks)).toBe(false)
    expect(isTrackAudible(tracks[1], tracks)).toBe(true)
    expect(isTrackAudible(makeTrack({ muted: true }), [makeTrack({ muted: true })])).toBe(false)
  })
})

describe('淡入淡出包络', () => {
  it('线性淡入/淡出且在端点归零', () => {
    const clip = makeClip()
    expect(fadeGainAt(clip, 0)).toBe(0)
    expect(fadeGainAt(clip, 0.25)).toBeCloseTo(0.5)
    expect(fadeGainAt(clip, 1)).toBe(1)
    expect(fadeGainAt(clip, 3)).toBe(1)
    expect(fadeGainAt(clip, 3.5)).toBeCloseTo(0.5)
    expect(fadeGainAt(clip, 4)).toBe(0)
    expect(fadeGainAt(clip, 10)).toBe(0)
  })

  it('淡入淡出重叠时取较小值', () => {
    const clip = makeClip({ trim_in: 0, trim_out: 4.2, fade_in: 3, fade_out: 3 })
    expect(fadeGainAt(clip, 2.1)).toBeCloseTo(0.7)
  })

  it('自动化断点覆盖淡入起点/结束/淡出起点/终点', () => {
    const points = fadeAutomationPoints(makeClip())
    expect(points.map((point) => point.time)).toEqual([0, 0.5, 3, 4])
    expect(points.map((point) => point.value)).toEqual([0, 1, 1, 0])
  })
})

describe('修剪与切割', () => {
  it('拖动起点同步移动 trim_in 与时间线 start', () => {
    const clip = makeClip()
    const right = trimClipEdge(clip, 'start', 0.5, asset.duration)
    expect(right.trim_in).toBeCloseTo(1.5)
    expect(right.start).toBeCloseTo(2.5)
    expect(clipDuration(right)).toBeCloseTo(3.5)

    const left = trimClipEdge(clip, 'start', -2, asset.duration)
    expect(left.trim_in).toBe(0)
    expect(left.start).toBe(1)
  })

  it('拖动终点受素材总时长与最小时长约束', () => {
    const clip = makeClip()
    expect(trimClipEdge(clip, 'end', 10, asset.duration).trim_out).toBe(10)
    expect(trimClipEdge(clip, 'end', -10, asset.duration).trim_out).toBeCloseTo(1.05)
    expect(trimClipEdge(clip, 'end', 0, 4.5).trim_out).toBeCloseTo(4.5)
  })

  it('在播放头处切割为互补两段，端点附近拒绝切割', () => {
    const clip = makeClip()
    const parts = splitClip(clip, 4, 'clip_right')
    expect(parts).not.toBeNull()
    if (!parts) throw new Error('expected split')
    expect(parts[0].trim_out).toBe(3)
    expect(parts[1].trim_in).toBe(3)
    expect(parts[1].start).toBe(4)
    expect(parts[1].id).toBe('clip_right')
    expect(clipDuration(parts[0])).toBeCloseTo(2)
    expect(clipDuration(parts[1])).toBeCloseTo(2)

    expect(splitClip(clip, 2.01, 'x')).toBeNull()
    expect(splitClip(clip, 5.99, 'x')).toBeNull()
  })
})

describe('吸附与拖动', () => {
  it('阈值内吸附最近目标，阈值外保留原值', () => {
    expect(snapTime(1.2, [0, 1.234, 5], 0.1)).toBe(1.234)
    expect(snapTime(3, [0, 1.234, 5], 0.2)).toBe(3)
    expect(snapTime(-1, [0, 5], 1)).toBe(0)
  })

  it('吸附目标包含 0、其他片段起点/终点与额外候选', () => {
    const tracks = [
      makeTrack({
        clips: [
          makeClip(),
          makeClip({ id: 'clip_2', start: 6, trim_in: 0, trim_out: 2 }),
        ],
      }),
    ]
    const targets = collectSnapTargets(tracks, 'clip_1', [3])
    expect(targets).toEqual([0, 3, 6, 8])
  })

  it('拖动片段时应用吸附', () => {
    const moved = moveClip(makeClip(), 3.8, [0, 4], 0.3)
    expect(moved.start).toBe(4)
  })
})

describe('峰值切片 / 缩放刻度 / 时间码', () => {
  it('按 trim 区间切片并降采样', () => {
    const peaks = Array.from({ length: 10 }, (_, index) => index)
    expect(slicePeaks(peaks, 10, 2, 6, 4)).toEqual([2, 3, 4, 5])
    expect(slicePeaks(peaks, 10, 2, 6, 2)).toEqual([2, 4])
    expect(slicePeaks([], 10, 0, 1, 4)).toEqual([])
  })

  it('缩放越小刻度间隔越大', () => {
    expect(timeStepForZoom(16)).toBe(5)
    expect(timeStepForZoom(60)).toBe(1)
    expect(timeStepForZoom(320)).toBe(0.25)
  })

  it('格式化时间码', () => {
    expect(formatTimecode(65.4)).toBe('1:05.4')
    expect(formatTimecode(5)).toBe('0:05.0')
  })
})

describe('片段构造与归一化', () => {
  it('由素材创建片段默认裁到素材末尾', () => {
    const clip = createClipFromAsset(asset, 3, 'clip_new')
    expect(clip.start).toBe(3)
    expect(clip.trim_in).toBe(0)
    expect(clip.trim_out).toBe(10)
    expect(clip.gain).toBe(1)
    expect(clip.fade_in).toBe(0)
  })

  it('归一化异常 trim 到素材范围与最小时长', () => {
    const normalized = normalizeClip(makeClip({ trim_out: 20, trim_in: 1 }), asset.duration)
    expect(normalized.trim_out).toBe(10)
    const reversed = normalizeClip(makeClip({ trim_in: 5, trim_out: 4 }), asset.duration)
    expect(reversed.trim_out).toBeGreaterThanOrEqual(reversed.trim_in)
  })
})

describe('PUT 载荷', () => {
  it('只包含契约允许的可写字段（id/created_at/updated_at 不回传）', () => {
    const project = makeProject([makeTrack()])
    const payload = buildProjectPutPayload(project)
    expect(Object.keys(payload).sort()).toEqual(['assets', 'sample_rate', 'title', 'tracks'])
    expect(payload).not.toHaveProperty('id')
    expect(payload).not.toHaveProperty('created_at')
    expect(payload).not.toHaveProperty('updated_at')
    expect(payload.tracks).toEqual(project.tracks)
    expect(payload.assets).toEqual(project.assets)
    expect(Object.keys(payload.tracks[0].clips[0]).sort()).toEqual(
      ['asset_id', 'fade_in', 'fade_out', 'gain', 'id', 'start', 'trim_in', 'trim_out'].sort(),
    )
  })
})
