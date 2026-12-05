import { describe, expect, it } from 'vitest'
import { buildScoreRows } from '@/features/compose/music/scoreLayout'
import {
  adjacentIndex,
  bandAtY,
  beatToX,
  clefForPitches,
  computeRowLayout,
  ghostBeatsPlan,
  groupTrackEvents,
  mergeTicksByBeat,
  noteAtPoint,
  pitchForY,
  xToBeat,
  yForPitch,
} from '@/features/compose/staffLayout'
import type { StaffGeometry } from '@/features/compose/staffLayout'
import type { Score } from '@/api/types'

const LOW_PIANO: Score = {
  title: '低音区',
  bpm: 120,
  time_signature: '4/4',
  key: 'C',
  melody: [{ pitch: 'C5', beats: 4, lyric: '' }],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [
    {
      id: 'trk_piano',
      name: '钢琴',
      program: 0,
      mode: 'auto',
      style: 'block_chords',
      events: [
        { pitch: 'C2', beats: 4, offset: 0 },
        { pitch: 'E2', beats: 4, offset: 0 },
        { pitch: 'G2', beats: 4, offset: 0 },
      ],
    },
  ],
}

const HIGH_PIANO: Score = {
  ...LOW_PIANO,
  accompaniment_tracks: [
    {
      ...LOW_PIANO.accompaniment_tracks![0],
      events: [
        { pitch: 'E4', beats: 4, offset: 0 },
        { pitch: 'G4', beats: 4, offset: 0 },
        { pitch: 'B4', beats: 4, offset: 0 },
      ],
    },
  ],
}

const rowOf = (score: Score) => buildScoreRows(score, 16)[0]

describe('staffLayout', () => {
  it('按实际音高选择谱号：低音区用低音谱号，高音区用高音谱号，鼓组用打击乐谱号', () => {
    expect(clefForPitches(0, ['C2', 'E2', 'G2'])).toBe('bass')
    expect(clefForPitches(0, ['C4', 'E4', 'G4'])).toBe('treble')
    expect(clefForPitches(-1, ['kick', 'snare'])).toBe('percussion')
    expect(clefForPitches(32, [])).toBe('bass')
  })

  it('低音区和弦会撑高行高并给出谱表位置，避免被 SVG 视口裁掉', () => {
    const low = computeRowLayout(rowOf(LOW_PIANO))
    const high = computeRowLayout(rowOf(HIGH_PIANO))
    expect(low.height).toBeGreaterThan(high.height)
    const lowTrack = low.tracks[0]
    const highTrack = high.tracks[0]
    expect(lowTrack.ledgerBelow).toBeGreaterThan(0)
    expect(highTrack.ledgerBelow).toBe(0)
    expect(lowTrack.staveTop).toBeGreaterThan(low.melody.staveTop)
    expect(low.tracks[0].top).toBe(low.melody.top + low.melody.height)
  })

  it('残响：y ↔ 音高在同一谱表内可逆', () => {
    const layout = computeRowLayout(rowOf(LOW_PIANO))
    const y = yForPitch('E2', layout.tracks[0])
    expect(y).not.toBeNull()
    expect(pitchForY(y as number, layout.tracks[0])).toBe('E2')
  })

  it('点击落音按五线谱线/间精确换算：高音谱表底线 E4、低音谱表底线 G2', () => {
    const layout = computeRowLayout(rowOf(LOW_PIANO))
    const melody = layout.melody
    const bass = layout.tracks[0]
    expect(pitchForY(melody.staveTop + melody.staveHeight, melody)).toBe('E4')
    expect(pitchForY(melody.staveTop + melody.staveHeight - 5, melody)).toBe('F4')
    expect(pitchForY(bass.staveTop + bass.staveHeight, bass)).toBe('G2')
    expect(yForPitch('E4', melody)).toBeCloseTo(melody.staveTop + melody.staveHeight)
  })

  it('幽灵音符补白：拆出的拍数之和等于缺口', () => {
    expect(ghostBeatsPlan(3).reduce((sum, value) => sum + value, 0)).toBeCloseTo(3)
    expect(ghostBeatsPlan(0.75).reduce((sum, value) => sum + value, 0)).toBeCloseTo(0.75)
    expect(ghostBeatsPlan(0)).toEqual([])
  })

  it('同拍事件合并成和弦，避免低音和弦被拆成错位的单音', () => {
    const groups = groupTrackEvents([
      { pitch: 'C2', beats: 4, offset: 0 },
      { pitch: 'E2', beats: 4, offset: 0 },
      { pitch: 'G2', beats: 4, offset: 4 },
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0].pitches).toEqual(['C2', 'E2'])
    expect(groups[0].indices).toEqual([0, 1])
    expect(groups[1].offset).toBe(4)
  })

  it('多谱表锚点按拍合并：同拍取中位，缺拍的由插值补齐', () => {
    expect(
      mergeTicksByBeat([
        { beat: 0, x: 100 },
        { beat: 0, x: 120 },
        { beat: 4, x: 300 },
        { beat: 4, x: 320 },
        { beat: 4, x: 340 },
      ]),
    ).toEqual([
      { beat: 0, x: 120 },
      { beat: 4, x: 320 },
    ])
  })

  it('拍位↔x 使用排版锚点做分段插值，点击音符头不会漂到相邻拍', () => {
    const row = rowOf(LOW_PIANO)
    const geo: StaffGeometry = {
      ticks: [
        { beat: 0, x: 100 },
        { beat: 4, x: 300 },
      ],
      trackTicks: {},
      melodyNotes: [{ index: 0, beat: 0, x: 100, y: 40 }],
      trackNotes: {},
      area: { left: 100, width: 200 },
    }
    expect(beatToX(2, geo, row)).toBeCloseTo(200)
    expect(xToBeat(200, geo, row)).toBe(2)
    expect(xToBeat(250, geo, row)).toBe(3)
    expect(xToBeat(100, geo, row)).toBe(0)
  })

  it('第 2 行起锚点为全局绝对拍位：x↔beat 只在行区间内夹取', () => {
    const longScore: Score = {
      ...LOW_PIANO,
      melody: [
        { pitch: 'C5', beats: 8, lyric: '' },
        { pitch: 'D5', beats: 8, lyric: '' },
      ],
      accompaniment_tracks: [],
    }
    const row1 = buildScoreRows(longScore, 8)[1]
    const geo: StaffGeometry = {
      ticks: [
        { beat: 8, x: 100 },
        { beat: 16, x: 300 },
      ],
      trackTicks: {},
      melodyNotes: [],
      trackNotes: {},
      area: { left: 100, width: 200 },
    }
    expect(beatToX(12, geo, row1)).toBeCloseTo(200)
    expect(xToBeat(200, geo, row1)).toBe(12)
    // 行区间外仍被夹到行首/行尾（不会回到 0）
    expect(xToBeat(90, geo, row1)).toBe(8)
    expect(xToBeat(400, geo, row1)).toBe(16)
  })

  it('音符命中带纵向容差：同 x 不同音高按二维距离取最近', () => {
    const notes = [
      { index: 0, beat: 0, x: 100, y: 40 },
      { index: 1, beat: 0, x: 102, y: 80 },
    ]
    expect(noteAtPoint(notes, 100, 42)?.index).toBe(0)
    expect(noteAtPoint(notes, 100, 78)?.index).toBe(1)
    // 纵向超出容差 → 视为空白
    expect(noteAtPoint(notes, 100, 120)).toBeNull()
    // 不传 y 时保持旧口径（只比 x）
    expect(noteAtPoint(notes, 101)?.index).toBe(0)
  })

  it('键盘导航：同轨相邻下标，无选中时取首/末', () => {
    expect(adjacentIndex([0, 1, 2], 1, 1)).toBe(2)
    expect(adjacentIndex([0, 1, 2], 1, -1)).toBe(0)
    expect(adjacentIndex([0, 1, 2], null, 1)).toBe(0)
    expect(adjacentIndex([0, 1, 2], null, -1)).toBe(2)
    expect(adjacentIndex([0, 1, 2], 2, 1)).toBe(2)
    expect(adjacentIndex([], null, 1)).toBeNull()
  })

  it('纵向命中带排除主旋律顶部装饰留白（和弦条不插入音符）', () => {
    const row = rowOf(LOW_PIANO)
    const layout = computeRowLayout(row)
    // 谱表内（含加线）→ melody
    expect(bandAtY(layout, layout.melody.staveTop + layout.melody.staveHeight / 2)).toBe('melody')
    expect(bandAtY(layout, layout.melody.staveTop - layout.melody.ledgerAbove)).toBe('melody')
    // 和弦标记条（谱表上方留白）→ 空白，不得落成"该行最高音"
    expect(bandAtY(layout, layout.melody.staveTop - layout.melody.ledgerAbove - 4)).toBeNull()
    expect(bandAtY(layout, 0)).toBeNull()
    // 伴奏轨仍按整块 band 命中
    expect(bandAtY(layout, layout.tracks[0].top + layout.tracks[0].height / 2)).toBe(0)
  })

  it('幽灵补白含附点值，保证补白总拍数精确', () => {
    expect(ghostBeatsPlan(3)).toEqual([3])
    expect(ghostBeatsPlan(1.5)).toEqual([1.5])
    expect(ghostBeatsPlan(0.75)).toEqual([0.75])
    expect(ghostBeatsPlan(3.0).reduce((sum, value) => sum + value, 0)).toBeCloseTo(3)
  })
})
