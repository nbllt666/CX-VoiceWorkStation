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

function melodyAnchors(hit: Element): Array<{ index: number; x: number; y: number }> {
  const raw = hit.getAttribute('data-melody-anchors') ?? ''
  return raw
    .split(',')
    .filter(Boolean)
    .map((triple) => {
      const [index, x, y] = triple.split(':')
      return { index: Number(index), x: Number(x), y: Number(y) }
    })
}

function trackAnchors(hit: Element, trackId: string): Array<{ index: number; x: number; y: number }> {
  const raw = hit.getAttribute('data-track-anchors') ?? ''
  return raw
    .split(';')
    .filter(Boolean)
    .filter((item) => item.startsWith(`${trackId},`))
    .map((item) => {
      const [, index, x, y] = item.split(',')
      return { index: Number(index), x: Number(x), y: Number(y) }
    })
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

  it('和弦留白区点击不插入音符（不落成该行最高音）', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const area = noteArea(hit)
    // 和弦 chip 条位于 melody band 顶部留白（谱表上方），不属于谱表可编辑区
    firePointer(hit, 'pointerdown', area.left + area.width / 2, LAYOUT.melody.top + 2)
    expect(props.onAddNote).not.toHaveBeenCalled()
    expect(props.onSelectNote).not.toHaveBeenCalled()
  })

  it('拖到另一条轨的谱表取消移动（跨轨落点不提交）', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    const band = LAYOUT.tracks[0]
    const y = band.top + band.height / 2
    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
    firePointer(hit, 'pointermove', anchors[2].x, y)
    firePointer(hit, 'pointerup', anchors[2].x, y)
    expect(props.onMoveNote).not.toHaveBeenCalled()
  })

  it('同轨留白落点不取消纵向改音高（谱表上缘音符仍可上移）', () => {
    const highScore: Score = {
      ...SCORE,
      melody: [{ pitch: 'C5', beats: 8, lyric: '' }],
      chords: [],
      accompaniment_tracks: [],
    }
    const { props } = renderStaff({ score: highScore })
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    const targetY = anchors[0].y - 20 // 越过谱表上缘（留白），仍属同轨手势
    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
    firePointer(hit, 'pointermove', anchors[0].x, targetY)
    firePointer(hit, 'pointerup', anchors[0].x, targetY)
    expect(props.onMoveNote).toHaveBeenCalledTimes(1)
    const payload = callsOf<{ pitch?: string }>(props.onMoveNote)[0]
    expect(payload.pitch).toBeDefined()
    expect(payload.pitch).not.toBe('C5')
  })

  it('默认行宽按整小节对齐（3/4 → 15 拍/行，不再固定 16）', () => {
    const threeFour: Score = {
      ...SCORE,
      time_signature: '3/4',
      melody: Array.from({ length: 20 }, () => ({ pitch: 'C4', beats: 1, lyric: '' })),
      chords: [],
      accompaniment_tracks: [],
    }
    renderStaff({ score: threeFour, beatsPerRow: undefined })
    expect(screen.getByTestId('score-row-0')).toHaveAttribute('data-row-beats', '15')
    expect(screen.getByTestId('score-row-1')).toHaveAttribute('data-row-beats', '5')
  })

  it('跨行长音符：行尾续出、下行行首续入（同一音符下标）', () => {
    const crossRow: Score = {
      ...SCORE,
      melody: [
        { pitch: 'C4', beats: 4, lyric: '一' },
        { pitch: 'D4', beats: 6, lyric: '二' },
        { pitch: 'E4', beats: 6, lyric: '三' },
      ],
      chords: [],
      accompaniment_tracks: [],
    }
    renderStaff({ score: crossRow, beatsPerRow: 8 })
    expect(screen.getByTestId('staff-tie-out-0-1')).toBeInTheDocument()
    expect(screen.getByTestId('staff-tie-in-1-1')).toBeInTheDocument()
    // 续段行首锚点仍指向原始下标 1（选中/删除/移动不分裂）
    const anchors = melodyAnchors(screen.getByTestId('staff-row-hit-1'))
    expect(anchors.map((item) => item.index)).toEqual([1, 2])
    // 续段不重复歌词输入（歌词只属于首段）
    expect(screen.getAllByLabelText('第 1 个音符歌词')).toHaveLength(1)
  })

  it('点击音符图形位置即选中该音符（用排版锚点而非线性拍位）', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    expect(anchors.map((item) => item.index)).toEqual([0, 1, 2, 3])

    firePointer(hit, 'pointerdown', anchors[2].x, anchors[2].y)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 2)

    // 锚点偏移不应再被视为空白
    firePointer(hit, 'pointerdown', anchors[0].x + 4, anchors[0].y)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 0)
  })

  it('命中判定带纵向容差：纵向远离符头即视为空白（不再只看 x）', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    // 同一 x、纵向偏离符头超过纵向容差（20px）但仍在谱表±加线内 → 不是"选中"，而是按拍位插入
    firePointer(hit, 'pointerdown', anchors[1].x, anchors[1].y - 25)
    expect(props.onSelectNote).not.toHaveBeenCalled()
    expect(props.onAddNote).toHaveBeenCalledTimes(1)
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
    firePointer(hit, 'pointerdown', anchors[1].x, anchors[1].y)
    firePointer(hit, 'pointermove', anchors[3].x, anchors[1].y + 20)
    firePointer(hit, 'pointerup', anchors[3].x, anchors[1].y + 20)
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
    // 纵向位移 20px（4 个音级）：按音级差改音高（E4 下移四级 = A3），不再按绝对 y 取自然音
    expect(payload.pitch).toBe('A3')
  })

  it('水平拖动只改拍位，不改音高（不丢升降号）', () => {
    const flatScore: Score = {
      ...SCORE,
      melody: [
        { pitch: 'Bb4', beats: 2, lyric: '' },
        { pitch: 'D5', beats: 2, lyric: '' },
        { pitch: 'F5', beats: 2, lyric: '' },
        { pitch: 'Bb5', beats: 2, lyric: '' },
      ],
    }
    const { props } = renderStaff({ score: flatScore })
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    // 起点与落点 y 只差 6px（不足 12px 改音高阈值），横向位移主导
    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
    firePointer(hit, 'pointermove', anchors[2].x, anchors[0].y + 6)
    firePointer(hit, 'pointerup', anchors[2].x, anchors[0].y + 6)
    const payload = callsOf<{ noteIndex: number; beat: number; pitch?: string }>(
      props.onMoveNote,
    )[0]
    expect(payload.noteIndex).toBe(0)
    expect(payload.pitch).toBeUndefined()
  })

  it('纵向拖动按音级差改音高并保留降号', () => {
    const flatScore: Score = {
      ...SCORE,
      melody: [{ pitch: 'Ab4', beats: 2, lyric: '' }, { pitch: 'C5', beats: 6, lyric: '' }],
    }
    const { props } = renderStaff({ score: flatScore })
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
    // 下移 15px（3 个音级）→ Ab4 → Eb4（降号保留，不会被改成自然音）
    firePointer(hit, 'pointermove', anchors[0].x, anchors[0].y + 15)
    firePointer(hit, 'pointerup', anchors[0].x, anchors[0].y + 15)
    const payload = callsOf<{ pitch?: string }>(props.onMoveNote)[0]
    expect(payload.pitch).toBe('Eb4')
  })

  it('打击乐轨：命中锚点选中，空白处按拍位插入并映射鼓键', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    const band = LAYOUT.tracks[0]
    const trackY = band.top + band.height / 2
    const anchors = trackAnchors(hit, 'trk_drum')
    expect(anchors.length).toBeGreaterThan(0)

    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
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
    const anchors = trackAnchors(hit, 'trk_piano')
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    // 在第 4 拍和弦右侧 20px 处点击（超出 16px 命中容差 → 走插入），
    // 该点用伴奏自身锚点应仍在第 4 拍附近；用主旋律锚点会偏到 3.25 拍。
    firePointer(hit, 'pointerdown', anchors[1].x + 20, anchors[1].y)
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
    firePointer(hit, 'pointerdown', anchors[1].x, anchors[1].y)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 1)
    firePointer(hit, 'pointermove', anchors[3].x, anchors[1].y + 30)
    firePointer(hit, 'pointerup', anchors[3].x, anchors[1].y + 30)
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

/** 两行谱面：16 拍旋律 + beatsPerRow=8 → 第 2 行覆盖第 8–16 拍 */
const LONG_SCORE: Score = {
  ...SCORE,
  melody: Array.from({ length: 8 }, (_, index) => ({
    pitch: index === 7 ? 'C5' : 'E4',
    beats: 2,
    lyric: '',
  })),
  chords: [{ chord: 'C', beats: 16 }],
  accompaniment_tracks: [],
}

describe('StaffScore 多行谱面与重绘预算', () => {
  it('第 2 行锚点写全局绝对拍位：中点插入落在第 12 拍（不再被吸到行首）', () => {
    const row1 = buildScoreRows(LONG_SCORE, 8)[1]
    const layout1 = computeRowLayout(row1)
    const { props } = renderStaff({ score: LONG_SCORE })
    const hit = screen.getByTestId('staff-row-hit-1')
    mockRect(hit)
    const area = noteArea(hit)
    const y = layout1.melody.staveTop + layout1.melody.staveHeight / 2

    firePointer(hit, 'pointerdown', area.left + (area.width * 7) / 8, y)
    const payload = callsOf<{ beat: number }>(props.onAddNote)[0]
    // row.start = 8、row.beats = 8 → 行内 7/8 处 = 第 15 拍（旧行为恒为 8 = 行首）
    expect(Math.abs(payload.beat - 15)).toBeLessThanOrEqual(0.5)
  })

  it('第 2 行的拖动落点同样是全局拍位', () => {
    const row1 = buildScoreRows(LONG_SCORE, 8)[1]
    const layout1 = computeRowLayout(row1)
    const { props } = renderStaff({ score: LONG_SCORE })
    const hit = screen.getByTestId('staff-row-hit-1')
    mockRect(hit)
    const anchors = melodyAnchors(hit)
    expect(anchors.map((item) => item.index)).toEqual([4, 5, 6, 7])
    const y = layout1.melody.staveTop + layout1.melody.staveHeight / 2
    firePointer(hit, 'pointerdown', anchors[0].x, anchors[0].y)
    firePointer(hit, 'pointermove', anchors[2].x, y)
    firePointer(hit, 'pointerup', anchors[2].x, y)
    const payload = callsOf<{ beat: number; pitch?: string }>(props.onMoveNote)[0]
    expect(payload.beat).toBeGreaterThanOrEqual(11)
    expect(payload.beat).toBeLessThanOrEqual(16)
  })

  it('第 2 行播放指针落在谱表内（不再被外推到右侧之外）', () => {
    renderStaff({ score: LONG_SCORE, beat: 12 })
    const hit = screen.getByTestId('staff-row-hit-1')
    mockRect(hit)
    const area = noteArea(hit)
    const playhead = screen.getByTestId('staff-playhead')
    const left = Number.parseFloat(String(playhead.style.left))
    expect(left).toBeGreaterThanOrEqual(area.left)
    expect(left).toBeLessThanOrEqual(area.left + area.width + 1)
  })

  it('选中音符不重建 VexFlow 行：高亮由独立覆盖层承担', () => {
    const { props, view } = renderStaff({ score: LONG_SCORE })
    const drawCount = () =>
      Number(screen.getByTestId('score-row-0').getAttribute('data-draw-count'))
    expect(drawCount()).toBe(1)

    view.rerender(
      <StaffScore
        {...props}
        score={LONG_SCORE}
        selection={{ trackId: 'melody', noteIndex: 2, chordIndex: null }}
      />,
    )
    // 选中态只更新覆盖层，绘制次数不变（旧行为：selection 在 drawRow 依赖里 → 每行重建）
    expect(drawCount()).toBe(1)
    expect(Number(screen.getByTestId('score-row-1').getAttribute('data-draw-count'))).toBe(1)
    expect(screen.getByTestId('staff-selected-0')).toBeInTheDocument()
  })
})

describe('StaffScore 附点时值', () => {
  it('时值下拉含附点项（1.5 / 3 拍）并可选中', () => {
    const onSetDuration = vi.fn()
    const dottedScore: Score = {
      ...SCORE,
      melody: [
        { pitch: 'C4', beats: 1.5, lyric: '' },
        { pitch: 'D4', beats: 6.5, lyric: '' },
      ],
      chords: [],
      accompaniment_tracks: [],
    }
    renderStaff({
      score: dottedScore,
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
      onSetDuration,
    })
    const select = screen.getByTestId('staff-duration-select') as HTMLSelectElement
    expect(select).toHaveValue('1.5')
    const values = Array.from(select.options).map((option) => option.value)
    expect(values).toContain('1.5')
    expect(values).toContain('3')
    fireEvent.change(select, { target: { value: '3' } })
    expect(onSetDuration).toHaveBeenCalledWith({ trackId: 'melody', noteIndex: 0, beats: 3 })
  })

  it('当前时值不在候选项内时追加只读 option（下拉不再显示为空）', () => {
    const oddScore: Score = {
      ...SCORE,
      melody: [{ pitch: 'C4', beats: 0.4, lyric: '' }],
      chords: [],
      accompaniment_tracks: [],
    }
    renderStaff({
      score: oddScore,
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
      onSetDuration: vi.fn(),
    })
    const select = screen.getByTestId('staff-duration-select') as HTMLSelectElement
    expect(select).toHaveValue('0.4')
  })
})

describe('StaffScore 键盘路径', () => {
  it('方向键移动选中、Esc 取消选中、Delete 删除', () => {
    const onDeleteNote = vi.fn()
    const onClearSelection = vi.fn()
    const { props } = renderStaff({
      selection: { trackId: 'melody', noteIndex: 1, chordIndex: null },
      onDeleteNote,
      onClearSelection,
    })
    const hit = screen.getByTestId('staff-row-hit-0')

    fireEvent.keyDown(hit, { key: 'ArrowRight' })
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 2)
    fireEvent.keyDown(hit, { key: 'ArrowLeft' })
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 0)

    fireEvent.keyDown(hit, { key: 'Delete' })
    expect(onDeleteNote).toHaveBeenCalledWith('melody', 1)

    fireEvent.keyDown(hit, { key: 'Escape' })
    expect(onClearSelection).toHaveBeenCalled()
  })

  it('方向键下移切换谱表轨（melody → 伴奏轨）', () => {
    const { props } = renderStaff({
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
    })
    fireEvent.keyDown(screen.getByTestId('staff-row-hit-0'), { key: 'ArrowDown' })
    expect(props.onSelectNote).toHaveBeenCalledWith('trk_drum', 0)
  })

  it('键盘 Delete 与鼠标路径共用末音符守卫（不再发必然失败的 delete_note）', () => {
    const onDeleteNote = vi.fn()
    const singleNoteScore: Score = {
      ...SCORE,
      melody: [{ pitch: 'C4', beats: 8, lyric: '' }],
      chords: [],
      accompaniment_tracks: [],
    }
    renderStaff({
      score: singleNoteScore,
      selection: { trackId: 'melody', noteIndex: 0, chordIndex: null },
      onDeleteNote,
    })
    fireEvent.keyDown(screen.getByTestId('staff-row-hit-0'), { key: 'Delete' })
    expect(onDeleteNote).not.toHaveBeenCalled()
    expect(screen.getByTestId('staff-key-hint-0')).toHaveTextContent('主旋律至少保留一个音符')
  })
})
