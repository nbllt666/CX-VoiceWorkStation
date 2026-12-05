/**
 * 05#10：五线谱 / 简谱的选中与锚点口径一致性用例。
 *
 * 判定唯一来源 = `features/compose/music/selection.ts`；高亮锚点 = `staffLayout.anchorsForSelection`。
 * 反证：把任一视图的判定改回内联（忽略 trackId / 忽略 noteIndex 为 null）→ 本文件失败。
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { JianpuScore } from '@/features/compose/JianpuScore'
import { StaffScore } from '@/features/compose/StaffScore'
import { anchorsForSelection } from '@/features/compose/staffLayout'
import type { StaffGeometry } from '@/features/compose/staffLayout'
import {
  findSelectedNote,
  isChordSelected,
  isNoteIndexSelected,
  isNoteSelected,
  noteStartBeat,
} from '@/features/compose/music/selection'
import { melodyStarts } from '@/features/compose/music/scoreLayout'
import { useUiStore } from '@/stores/uiStore'

const SCORE: Score = {
  title: '双视图一致性',
  bpm: 120,
  time_signature: '4/4',
  key: 'C',
  melody: [
    { pitch: 'C4', beats: 1, lyric: '' },
    { pitch: 'E4', beats: 1, lyric: '' },
    { pitch: 'G4', beats: 1, lyric: '' },
    { pitch: 'C5', beats: 1, lyric: '' },
  ],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [
    {
      id: 'trk_bass',
      name: '贝斯',
      program: 32,
      mode: 'manual',
      events: [
        { pitch: 'C3', beats: 2, offset: 0 },
        { pitch: 'G3', beats: 2, offset: 2 },
      ],
    },
  ],
}

const GEOMETRY: StaffGeometry = {
  ticks: [
    { beat: 0, x: 100 },
    { beat: 1, x: 150 },
  ],
  trackTicks: { trk_bass: [{ beat: 0, x: 100 }, { beat: 2, x: 220 }] },
  melodyNotes: [
    { index: 0, beat: 0, x: 100, y: 40 },
    { index: 1, beat: 1, x: 150, y: 40 },
  ],
  trackNotes: { trk_bass: [{ index: 1, beat: 2, x: 220, y: 88 }] },
  area: { left: 90, width: 200 },
}

function emptySelection() {
  return { trackId: 'melody', noteIndex: null as number | null, chordIndex: null as number | null }
}

function renderStaff(selection: { trackId: string; noteIndex: number | null; chordIndex: number | null }) {
  return render(
    <StaffScore
      score={SCORE}
      selection={selection}
      beatsPerRow={8}
      onSelectNote={vi.fn()}
      onSelectChord={vi.fn()}
      onAddNote={vi.fn()}
      onMoveNote={vi.fn()}
      onEditLyric={vi.fn()}
    />,
  )
}

function renderJianpu(selection: { trackId: string; noteIndex: number | null; chordIndex: number | null }) {
  return render(
    <JianpuScore
      score={SCORE}
      selection={selection}
      onSelectNote={vi.fn()}
      onSelectChord={vi.fn()}
      onAddNote={vi.fn()}
      onMoveNote={vi.fn()}
      onEditLyric={vi.fn()}
    />,
  )
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
  window.localStorage.clear()
  // jsdom 无 canvas：为 VexFlow 文本度量提供最小桩
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 0 }),
  } as unknown as CanvasRenderingContext2D)
})

describe('选中判定唯一来源', () => {
  it('isNoteSelected 同时校验轨与下标（不同轨同下标不算选中）', () => {
    const selection = { trackId: 'melody', noteIndex: 2, chordIndex: null }
    expect(isNoteSelected(selection, 'melody', 2)).toBe(true)
    expect(isNoteSelected(selection, 'melody', 1)).toBe(false)
    expect(isNoteSelected(selection, 'trk_bass', 2)).toBe(false)
    // noteIndex=null 时不匹配任何下标（等价于改造前的 `null === note.index` 恒 false）
    expect(isNoteSelected(emptySelection(), 'melody', 0)).toBe(false)
    expect(isNoteIndexSelected('trk_bass', 1, 'trk_bass', 1)).toBe(true)
    expect(isNoteIndexSelected('trk_bass', 1, 'melody', 1)).toBe(false)
  })

  it('isChordSelected 只在 chordIndex 精确相等时为真', () => {
    expect(isChordSelected({ trackId: 'melody', noteIndex: null, chordIndex: 0 }, 0)).toBe(true)
    expect(isChordSelected({ trackId: 'melody', noteIndex: null, chordIndex: 0 }, 1)).toBe(false)
    expect(isChordSelected(emptySelection(), 0)).toBe(false)
  })
})

describe('findSelectedNote / noteStartBeat', () => {
  it('解析主旋律与伴奏轨的当前选中音符；越界/无选中返回 null', () => {
    expect(findSelectedNote(SCORE, { trackId: 'melody', noteIndex: 2, chordIndex: null })?.pitch).toBe('G4')
    const event = findSelectedNote(SCORE, { trackId: 'trk_bass', noteIndex: 1, chordIndex: null })
    expect(event?.pitch).toBe('G3')
    expect(findSelectedNote(SCORE, { trackId: 'melody', noteIndex: 9, chordIndex: null })).toBeNull()
    expect(findSelectedNote(SCORE, { trackId: 'missing', noteIndex: 0, chordIndex: null })).toBeNull()
    expect(findSelectedNote(SCORE, emptySelection())).toBeNull()
    expect(findSelectedNote(null, { trackId: 'melody', noteIndex: 0, chordIndex: null })).toBeNull()
  })

  it('起始拍位与 melodyStarts 同源；伴奏轨取 event.offset', () => {
    const starts = melodyStarts(SCORE.melody)
    starts.forEach((item, index) => {
      expect(noteStartBeat(SCORE, 'melody', index)).toBe(item.start)
    })
    expect(noteStartBeat(SCORE, 'melody', 3)).toBe(3)
    expect(noteStartBeat(SCORE, 'trk_bass', 1)).toBe(2)
    expect(noteStartBeat(SCORE, 'trk_bass', 5)).toBeNull()
    expect(noteStartBeat(SCORE, 'melody', 4)).toBeNull()
    expect(noteStartBeat(null, 'melody', 0)).toBeNull()
  })
})

describe('anchorsForSelection', () => {
  it('按选中轨与下标过滤几何锚点；无几何/无选中为空', () => {
    expect(
      anchorsForSelection(GEOMETRY, { trackId: 'melody', noteIndex: 1 }).map((item) => item.index),
    ).toEqual([1])
    expect(
      anchorsForSelection(GEOMETRY, { trackId: 'trk_bass', noteIndex: 1 }).map((item) => item.x),
    ).toEqual([220])
    // 同一 index 但不同轨：不得串轨高亮
    expect(anchorsForSelection(GEOMETRY, { trackId: 'trk_bass', noteIndex: 0 })).toEqual([])
    expect(anchorsForSelection(GEOMETRY, { trackId: 'melody', noteIndex: null })).toEqual([])
    expect(anchorsForSelection(null, { trackId: 'melody', noteIndex: 0 })).toEqual([])
  })
})

describe('双视图渲染一致性', () => {
  it('同一条 Selection：五线谱覆盖层与简谱 aria-pressed 指向同一音符', () => {
    const selection = { trackId: 'melody', noteIndex: 2, chordIndex: null }

    const staffView = renderStaff(selection)
    expect(screen.getAllByTestId('staff-selected-0')).toHaveLength(1)
    staffView.unmount()

    renderJianpu(selection)
    expect(screen.getByTestId('jianpu-note-2')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('jianpu-note-1')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('jianpu-note-3')).toHaveAttribute('aria-pressed', 'false')
  })

  it('伴奏轨选中：简谱只高亮该轨组，主旋律同下标不得被点亮（轨维度不丢失）', () => {
    renderJianpu({ trackId: 'trk_bass', noteIndex: 1, chordIndex: null })
    // 组 testid 以组内首个事件下标结尾：offset=2 的组 = 下标 1
    expect(screen.getByTestId('jianpu-track-note-trk_bass-1')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('jianpu-track-note-trk_bass-0')).toHaveAttribute('aria-pressed', 'false')
    // 主旋律第 1 个音符同样下标为 1：旧内联实现忽略 trackId 时会被误点亮
    expect(screen.getByTestId('jianpu-note-1')).toHaveAttribute('aria-pressed', 'false')
  })

  it('和弦选中：两视图 chip 的 aria-pressed 同步', () => {
    const selection = { trackId: 'melody', noteIndex: null, chordIndex: 0 }
    const staffView = renderStaff(selection)
    expect(screen.getByRole('button', { name: /和弦 C/ })).toHaveAttribute('aria-pressed', 'true')
    staffView.unmount()

    renderJianpu(selection)
    expect(screen.getByRole('button', { name: /和弦 C/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('无选中（noteIndex=null）时两视图都没有高亮', () => {
    const staffView = renderStaff(emptySelection())
    expect(screen.queryAllByTestId('staff-selected-0')).toHaveLength(0)
    staffView.unmount()

    renderJianpu(emptySelection())
    expect(screen.getByTestId('jianpu-note-0')).toHaveAttribute('aria-pressed', 'false')
  })
})
