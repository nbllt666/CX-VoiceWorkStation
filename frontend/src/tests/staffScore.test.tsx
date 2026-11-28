import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { StaffScore } from '@/features/compose/StaffScore'
import { buildScoreRows } from '@/features/compose/music/scoreLayout'
import { computeRowLayout, pitchForY } from '@/features/compose/staffLayout'
import { DRUM_KEYS } from '@/features/compose/music/inventory'
import { useUiStore } from '@/stores/uiStore'

const SCORE: Score = {
  title: '谱面交互',
  bpm: 120,
  time_signature: '4/4',
  key: 'C',
  melody: [
    { pitch: 'C4', beats: 2, lyric: '星' },
    { pitch: 'E4', beats: 2, lyric: '夜' },
    { pitch: 'G4', beats: 2, lyric: '' },
    { pitch: 'C5', beats: 2, lyric: '' },
  ],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [
    {
      id: 'trk_drum',
      name: '鼓组',
      program: -1,
      mode: 'auto',
      style: 'rock_4beat',
      volume: 92,
      pan: 64,
      events: [{ pitch: 'kick', beats: 1, offset: 0 }],
    },
  ],
}

const ROW = buildScoreRows(SCORE, 8)[0]
const LAYOUT = computeRowLayout(ROW)

function mockRect(element: Element, width = 560, height = 400): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect)
}

/** jsdom 无 PointerEvent：用 MouseEvent 触发 pointerdown/move/up（带 clientX/Y） */
function firePointer(element: Element, type: string, clientX: number, clientY: number): void {
  fireEvent(
    element,
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }),
  )
}

function melodyAnchors(hit: Element): Array<{ index: number; x: number }> {
  const raw = hit.getAttribute('data-melody-anchors') ?? ''
  return raw
    .split(',')
    .filter(Boolean)
    .map((pair) => {
      const [index, x] = pair.split(':')
      return { index: Number(index), x: Number(x) }
    })
}

function trackAnchors(hit: Element, trackId: string): number[] {
  const raw = hit.getAttribute('data-track-anchors') ?? ''
  return raw
    .split(';')
    .filter(Boolean)
    .filter((item) => item.startsWith(`${trackId},`))
    .map((item) => Number(item.split(',')[2]))
}

function noteArea(hit: Element): { left: number; width: number } {
  return {
    left: Number(hit.getAttribute('data-note-left')),
    width: Number(hit.getAttribute('data-note-width')),
  }
}

/** 读取 spy 的调用参数（props 经 Partial 展开后类型被放宽为普通函数） */
function callsOf<T>(fn: unknown): T[] {
  return (fn as { mock: { calls: T[][] } }).mock.calls.map((args) => args[0])
}

function renderStaff(overrides: Partial<Parameters<typeof StaffScore>[0]> = {}) {
  const props = {
    score: SCORE,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    beatsPerRow: 8,
    onSelectNote: vi.fn(),
    onSelectChord: vi.fn(),
    onAddNote: vi.fn(),
    onMoveNote: vi.fn(),
    onEditLyric: vi.fn(),
    ...overrides,
  }
  const view = render(<StaffScore {...props} />)
  return { props, view }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
  window.localStorage.clear()
  // jsdom 无 canvas 实现：为 VexFlow 文本度量提供最小桩，避免渲染期抛错
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: () => ({ width: 0 }),
  } as unknown as CanvasRenderingContext2D)
})

describe('StaffScore', () => {
  it('渲染行、和弦标记与歌词输入', () => {
    renderStaff()
    expect(screen.getByTestId('score-row-0')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /和弦 C/ })).toBeInTheDocument()
    expect(screen.getByLabelText('第 0 个音符歌词')).toHaveValue('星')
  })

  it('点击音符图形位置即选中该音符（用排版锚点而非线性拍位）', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    expect(anchors.map((item) => item.index)).toEqual([0, 1, 2, 3])

    firePointer(hit, 'pointerdown', anchors[2].x, LAYOUT.melody.top + 40)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 2)

    // 锚点偏移不应再被视为空白
    firePointer(hit, 'pointerdown', anchors[0].x + 4, LAYOUT.melody.top + 40)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 0)
  })

  it('点击空白按拍位插入音符，音高由纵向位置决定', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const area = noteArea(hit)
    const y = LAYOUT.melody.top + 40
    firePointer(hit, 'pointerdown', area.left + (area.width * 7) / 8, y)
    expect(props.onAddNote).toHaveBeenCalledTimes(1)
    const payload = callsOf<{ trackId: string; beat: number; pitch: string; beats: number }>(
      props.onAddNote,
    )[0]
    expect(payload.trackId).toBe('melody')
    // 锚点插值不是严格线性：允许半拍内的偏差，但要落在第 7 拍附近而不是被吸附到相邻音符
    expect(Math.abs(payload.beat - 7)).toBeLessThanOrEqual(0.75)
    expect(payload.pitch).toBe(pitchForY(y, LAYOUT.melody))
    expect(payload.beats).toBe(1)
  })

  it('拖动音符发出 move_note 映射：拖到第 4 个音符位置即落在第 6 拍', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    const y = LAYOUT.melody.top + 30
    firePointer(hit, 'pointerdown', anchors[1].x, y)
    firePointer(hit, 'pointermove', anchors[3].x, y + 20)
    firePointer(hit, 'pointerup', anchors[3].x, y + 20)
    expect(props.onMoveNote).toHaveBeenCalledTimes(1)
    const payload = callsOf<{
      trackId: string
      noteIndex: number
      beat: number
      pitch?: string
    }>(props.onMoveNote)[0]
    expect(payload.trackId).toBe('melody')
    expect(payload.noteIndex).toBe(1)
    expect(Math.abs(payload.beat - 6)).toBeLessThanOrEqual(0.25)
    expect(payload.pitch).toBe(pitchForY(y + 20, LAYOUT.melody))
  })

  it('打击乐轨：命中锚点选中，空白处按拍位插入并映射鼓键', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const band = LAYOUT.tracks[0]
    const trackY = band.top + band.height / 2
    const anchors = trackAnchors(hit, 'trk_drum')
    expect(anchors.length).toBeGreaterThan(0)

    firePointer(hit, 'pointerdown', anchors[0], trackY)
    expect(props.onSelectNote).toHaveBeenCalledWith('trk_drum', 0)

    const area = noteArea(hit)
    firePointer(hit, 'pointerdown', area.left + area.width / 2, trackY)
    expect(props.onAddNote).toHaveBeenCalledTimes(1)
    const payload = callsOf<{ trackId: string; pitch: string; beat: number }>(props.onAddNote)[0]
    expect(payload.trackId).toBe('trk_drum')
    expect(DRUM_KEYS.map((item) => item.key)).toContain(payload.pitch)
    // 伴奏轨用自己谱表的锚点换算拍位：行内中点应落在第 4 拍，而不是被主旋律映射带偏
    expect(Math.abs(payload.beat - 4)).toBeLessThanOrEqual(0.5)
  })

  it('伴奏轨插入用自身谱表锚点：中点落在第 4 拍（主旋律映射会偏到 3.25）', () => {
    const melodicTrackScore: Score = {
      ...SCORE,
      accompaniment_tracks: [
        {
          id: 'trk_piano',
          name: '钢琴',
          program: 0,
          mode: 'auto',
          style: 'block_chords',
          events: [
            { pitch: 'C3', beats: 4, offset: 0 },
            { pitch: 'G3', beats: 4, offset: 4 },
          ],
        },
      ],
    }
    const { props } = renderStaff({ score: melodicTrackScore })
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const layout = computeRowLayout(buildScoreRows(melodicTrackScore, 8)[0])
    const band = layout.tracks[0]
    const anchors = trackAnchors(hit, 'trk_piano')
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    // 在第 4 拍和弦右侧 20px 处点击（超出 16px 命中容差 → 走插入），
    // 该点用伴奏自身锚点应仍在第 4 拍附近；用主旋律锚点会偏到 3.25 拍。
    firePointer(hit, 'pointerdown', anchors[1] + 20, band.top + band.height / 2)
    const payload = callsOf<{ trackId: string; beat: number }>(props.onAddNote)[0]
    expect(payload.trackId).toBe('trk_piano')
    expect(Math.abs(payload.beat - 4)).toBeLessThanOrEqual(0.25)
  })

  it('行内歌词失焦提交；和弦点击与缩放', () => {
    const { props } = renderStaff()
    const lyric = screen.getByLabelText('第 0 个音符歌词')
    fireEvent.change(lyric, { target: { value: '新' } })
    fireEvent.blur(lyric)
    expect(props.onEditLyric).toHaveBeenCalledWith(0, '新')

    fireEvent.click(screen.getByRole('button', { name: /和弦 C/ }))
    expect(props.onSelectChord).toHaveBeenCalledWith(0)

    fireEvent.click(screen.getByRole('button', { name: '放大' }))
    expect(screen.getByTestId('staff-zoom')).toHaveTextContent('110%')
  })

  it('播放中禁用新增/拖动，只允许选择与定位', () => {
    const onSeek = vi.fn()
    const { props } = renderStaff({ disabled: true, onSeek })
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const area = noteArea(hit)
    const y = LAYOUT.melody.top + 40

    firePointer(hit, 'pointerdown', area.left + (area.width * 7) / 8, y)
    expect(props.onAddNote).not.toHaveBeenCalled()
    expect(onSeek).toHaveBeenCalledTimes(1)

    const anchors = melodyAnchors(hit)
    firePointer(hit, 'pointerdown', anchors[1].x, y)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 1)
    firePointer(hit, 'pointermove', anchors[3].x, y + 30)
    firePointer(hit, 'pointerup', anchors[3].x, y + 30)
    expect(props.onMoveNote).not.toHaveBeenCalled()
  })

  it('选中音符可调整时值（1/16–全音符）', () => {
    const onSetDuration = vi.fn()
    renderStaff({
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
      onSetDuration,
    })
    const select = screen.getByTestId('staff-duration-select')
    expect(select).toHaveValue('2')
    fireEvent.change(select, { target: { value: '0.25' } })
    expect(onSetDuration).toHaveBeenCalledWith({ trackId: 'melody', noteIndex: 0, beats: 0.25 })
    fireEvent.change(select, { target: { value: '4' } })
    expect(onSetDuration).toHaveBeenCalledWith({ trackId: 'melody', noteIndex: 0, beats: 4 })
  })

  it('可切换到简谱视图，并在刷新后保持选择', () => {
    renderStaff()
    fireEvent.click(screen.getByTestId('score-view-jianpu'))
    expect(screen.getByTestId('jianpu-row-0')).toBeInTheDocument()
    expect(window.localStorage.getItem('vws.score.view')).toBe('jianpu')
    fireEvent.click(screen.getByTestId('score-view-staff'))
    expect(screen.getByTestId('score-row-0')).toBeInTheDocument()
  })
})
