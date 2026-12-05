import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { JianpuScore, JIANPU_BEAT_WIDTH, JIANPU_CONTENT_PAD, durationMarks, jianpuToken, keyRootOf } from '@/features/compose/JianpuScore'
import { useUiStore } from '@/stores/uiStore'

const SCORE: Score = {
  title: '简谱',
  bpm: 120,
  time_signature: '4/4',
  key: 'C',
  melody: [
    { pitch: 'C4', beats: 1, lyric: '一' },
    { pitch: 'E4', beats: 1, lyric: '二' },
    { pitch: 'G4', beats: 1, lyric: '' },
    { pitch: 'C5', beats: 1, lyric: '' },
  ],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [
    {
      id: 'trk_bass',
      name: '贝斯',
      program: 32,
      mode: 'auto',
      style: 'block_chords',
      events: [{ pitch: 'C3', beats: 2, offset: 0 }],
    },
  ],
}

function mockRect(element: Element, width = 312, height = 200): void {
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

function firePointer(element: Element, type: string, clientX: number, clientY: number): void {
  fireEvent(
    element,
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }),
  )
}

function callsOf<T>(fn: unknown): T[] {
  return (fn as { mock: { calls: T[][] } }).mock.calls.map((args) => args[0])
}

function baseProps(score: Score) {
  return {
    score,
    selection: { trackId: 'melody', noteIndex: null, chordIndex: null },
    onSelectNote: vi.fn(),
    onSelectChord: vi.fn(),
    onAddNote: vi.fn(),
    onMoveNote: vi.fn(),
    onEditLyric: vi.fn(),
  }
}

function renderJianpu(overrides: Partial<Parameters<typeof JianpuScore>[0]> = {}) {
  const props = { ...baseProps(SCORE), ...overrides }
  const view = render(<JianpuScore {...props} />)
  return { props, view }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('jianpuToken / durationMarks', () => {
  it('C 调音高映射为 1–7 级数，并给出高低音点', () => {
    expect(jianpuToken('C4', 0)).toEqual({ degree: '1', dotsAbove: 0, dotsBelow: 0 })
    expect(jianpuToken('E4', 0)?.degree).toBe('3')
    expect(jianpuToken('G4', 0)?.degree).toBe('5')
    expect(jianpuToken('C5', 0)?.dotsAbove).toBe(1)
    expect(jianpuToken('C3', 0)?.dotsBelow).toBe(1)
    expect(jianpuToken('C#4', 0)?.degree).toBe('#1')
  })

  it('高低音点按调主音基准计算（G 调 C5 不带点）', () => {
    expect(jianpuToken('G4', 7)?.degree).toBe('1')
    expect(jianpuToken('G4', 7)?.dotsAbove).toBe(0)
    expect(jianpuToken('C5', 7)?.degree).toBe('4')
    expect(jianpuToken('C5', 7)?.dotsAbove).toBe(0)
    expect(jianpuToken('F#4', 7)?.dotsBelow).toBe(1)
    expect(jianpuToken('G5', 7)?.dotsAbove).toBe(1)
  })

  it('拍数映射为横线/下划线（附点单独给出附点个数）', () => {
    expect(durationMarks(4)).toEqual({ dashes: 3, underlines: 0, dots: 0 })
    expect(durationMarks(2)).toEqual({ dashes: 1, underlines: 0, dots: 0 })
    expect(durationMarks(1)).toEqual({ dashes: 0, underlines: 0, dots: 0 })
    expect(durationMarks(0.5)).toEqual({ dashes: 0, underlines: 1, dots: 0 })
    expect(durationMarks(0.25)).toEqual({ dashes: 0, underlines: 2, dots: 0 })
    // 附点时值不再被读成整数拍：3 = 附点二分、1.5 = 附点四分、0.75 = 附点八分
    expect(durationMarks(3)).toEqual({ dashes: 1, underlines: 0, dots: 1 })
    expect(durationMarks(1.5)).toEqual({ dashes: 0, underlines: 0, dots: 1 })
    expect(durationMarks(0.75)).toEqual({ dashes: 0, underlines: 1, dots: 1 })
  })

  it('小调调号走关系大调（Am → C、Em → G、Dm → F）', () => {
    expect(keyRootOf('Am')).toBe(0)
    expect(keyRootOf('Em')).toBe(7)
    expect(keyRootOf('Dm')).toBe(5)
    expect(keyRootOf('A minor')).toBe(0)
    expect(keyRootOf('A')).toBe(9)
    expect(keyRootOf('Amaj')).toBe(9)
    expect(keyRootOf(undefined)).toBe(0)
    // Am 谱：A4 是 6 级、C4 是 1 级（旧实现按 A 大调 => A4 是 1 级）
    expect(jianpuToken('A4', keyRootOf('Am'))?.degree).toBe('6')
    expect(jianpuToken('C4', keyRootOf('Am'))?.degree).toBe('1')
    // 注：级数表按音高类（C 大调口径）映射，同音异名（G#/Ab）仍统一显示为 b6，属既有口径
  })
})

describe('JianpuScore', () => {
  it('按小节渲染数字、歌词与和弦标记', () => {
    renderJianpu()
    expect(screen.getByTestId('jianpu-row-0')).toBeInTheDocument()
    expect(screen.getByTestId('jianpu-note-0')).toHaveTextContent('1')
    expect(screen.getByTestId('jianpu-note-1')).toHaveTextContent('3')
    expect(screen.getByTestId('jianpu-note-3')).toHaveTextContent('1')
    expect(screen.getByLabelText('第 0 个音符歌词')).toHaveValue('一')
    expect(screen.getByRole('button', { name: /和弦 C/ })).toBeInTheDocument()
  })

  it('点数字选中音符；点空白按拍位插入（沿用相邻音高）', () => {
    const { props } = renderJianpu()
    const row = screen.getByTestId('jianpu-row-0')
    mockRect(row)
    firePointer(screen.getByTestId('jianpu-note-2'), 'pointerdown', JIANPU_CONTENT_PAD + 2 * JIANPU_BEAT_WIDTH, 40)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 2)

    // 第 2.5 拍为空白（第 3 拍是 C5）
    firePointer(screen.getByTestId('jianpu-lane-melody'), 'pointerdown', JIANPU_CONTENT_PAD + 2.5 * JIANPU_BEAT_WIDTH, 40)
    const payload = callsOf<{ trackId: string; beat: number; pitch: string; beats: number }>(
      props.onAddNote,
    )[0]
    expect(payload.trackId).toBe('melody')
    expect(payload.beat).toBe(2.5)
    expect(payload.pitch).toBe('G4')
    expect(payload.beats).toBe(1)
  })

  it('6/8 按 3 拍分行（分母参与换算，不再取分子 6）', () => {
    const sixEight: Score = {
      ...SCORE,
      time_signature: '6/8',
      melody: Array.from({ length: 6 }, () => ({ pitch: 'C4', beats: 1, lyric: '' })),
      chords: [],
      accompaniment_tracks: [],
    }
    render(<JianpuScore {...baseProps(sixEight)} />)
    // 6 拍 / 每行 3 拍 → 2 行；下标 2 在第 1 行、下标 3 在第 2 行
    expect(within(screen.getByTestId('jianpu-row-0')).getByTestId('jianpu-note-2')).toBeInTheDocument()
    expect(within(screen.getByTestId('jianpu-row-0')).queryByTestId('jianpu-note-3')).toBeNull()
    expect(within(screen.getByTestId('jianpu-row-1')).getByTestId('jianpu-note-3')).toBeInTheDocument()
  })

  it('6/8 行宽被 360px 下限兜底时，点击仍按 beatWidth 映射（不随行宽均摊）', () => {
    const sixEight: Score = {
      ...SCORE,
      time_signature: '6/8',
      melody: Array.from({ length: 6 }, () => ({ pitch: 'C4', beats: 1, lyric: '' })),
      chords: [],
      accompaniment_tracks: [],
    }
    const { props } = renderJianpu({ score: sixEight })
    // 行实际 inline 宽度 = max(360, 3*64+56) = 360；命中必须与音符绘制同一把尺（64px/拍）
    const row0 = screen.getByTestId('jianpu-row-0')
    mockRect(row0, 360)
    firePointer(
      within(row0).getByTestId('jianpu-lane-melody'),
      'pointerdown',
      JIANPU_CONTENT_PAD + JIANPU_BEAT_WIDTH,
      40,
    )
    const payload = callsOf<{ beat: number }>(props.onAddNote)[0]
    expect(payload.beat).toBe(1)
  })

  it('6/8 画复拍子分组线（3+3 的中线），4/4 不画', () => {
    const sixEight: Score = {
      ...SCORE,
      time_signature: '6/8',
      melody: Array.from({ length: 6 }, () => ({ pitch: 'C4', beats: 1, lyric: '' })),
      chords: [],
      accompaniment_tracks: [],
    }
    const { view } = renderJianpu({ score: sixEight })
    // 每小节 3 拍，组边界在 1.5 拍：第 0 行 1.5、第 1 行 4.5
    expect(screen.getByTestId('jianpu-group-0-1.5')).toBeInTheDocument()
    expect(screen.getByTestId('jianpu-group-1-4.5')).toBeInTheDocument()
    view.unmount()

    renderJianpu()
    expect(screen.queryAllByTestId(/^jianpu-group-/)).toHaveLength(0)
  })

  it('跨行长音符在简谱上切分为两段并标续入/续出', () => {
    const crossRow: Score = {
      ...SCORE,
      melody: [
        { pitch: 'C4', beats: 4, lyric: '一' },
        { pitch: 'D4', beats: 6, lyric: '二' },
      ],
      chords: [],
      accompaniment_tracks: [],
      time_signature: '4/4',
    }
    renderJianpu({ score: crossRow })
    // 4/4 每行 4 拍：D4（第 4 拍起 6 拍）在第 1 行露 4 拍并续出，第 2 行续入 2 拍
    const row1 = screen.getByTestId('jianpu-row-1')
    expect(within(row1).getByTestId('jianpu-note-1')).toHaveAttribute(
      'data-continues-next',
      'true',
    )
    const row2 = screen.getByTestId('jianpu-row-2')
    expect(within(row2).getByTestId('jianpu-note-1')).toHaveAttribute(
      'data-continues-from-prev',
      'true',
    )
    // 续段不重复歌词输入
    expect(screen.getAllByLabelText('第 1 个音符歌词')).toHaveLength(1)
  })

  it('伴奏轨数字行可点选与插入', () => {
    const { props } = renderJianpu()
    mockRect(screen.getByTestId('jianpu-row-0'))
    const lane = screen.getByTestId('jianpu-lane-trk_bass')
    firePointer(screen.getByTestId('jianpu-track-note-trk_bass-0'), 'pointerdown', 0, 120)
    expect(props.onSelectNote).toHaveBeenCalledWith('trk_bass', 0)

    firePointer(lane, 'pointerdown', JIANPU_CONTENT_PAD + 2 * JIANPU_BEAT_WIDTH, 120)
    const payload = callsOf<{ trackId: string; beat: number; pitch: string }>(props.onAddNote)[0]
    expect(payload.trackId).toBe('trk_bass')
    expect(payload.beat).toBe(2)
    expect(payload.pitch).toBe('C3')
  })

  it('左右拖动改拍位，上下拖动改八度', () => {
    const { props } = renderJianpu()
    mockRect(screen.getByTestId('jianpu-row-0'))
    const note = screen.getByTestId('jianpu-note-1')
    firePointer(note, 'pointerdown', JIANPU_CONTENT_PAD + JIANPU_BEAT_WIDTH, 40)
    firePointer(note, 'pointermove', JIANPU_CONTENT_PAD + 3 * JIANPU_BEAT_WIDTH, 40)
    firePointer(note, 'pointerup', JIANPU_CONTENT_PAD + 3 * JIANPU_BEAT_WIDTH, 40)
    const moved = callsOf<{ trackId: string; noteIndex: number; beat: number; pitch?: string }>(
      props.onMoveNote,
    )[0]
    expect(moved.trackId).toBe('melody')
    expect(moved.noteIndex).toBe(1)
    expect(moved.beat).toBe(3)
    expect(moved.pitch).toBeUndefined()
  })

  it('上下拖动一个八度会改音高', () => {
    const { props } = renderJianpu()
    mockRect(screen.getByTestId('jianpu-row-0'))
    const note = screen.getByTestId('jianpu-note-0')
    firePointer(note, 'pointerdown', 0, 60)
    firePointer(note, 'pointermove', 0, 30)
    firePointer(note, 'pointerup', 0, 30)
    const moved = callsOf<{ trackId: string; noteIndex: number; beat: number; pitch?: string }>(
      props.onMoveNote,
    )[0]
    expect(moved.noteIndex).toBe(0)
    expect(moved.beat).toBe(0)
    expect(moved.pitch).toBe('C5')
  })

  it('第二行起上下拖动改八度时保持原拍位（不叠加行起点）', () => {
    const longScore: Score = {
      ...SCORE,
      melody: Array.from({ length: 8 }, (_, index) => ({
        pitch: index === 4 ? 'E4' : 'C4',
        beats: 1,
        lyric: '',
      })),
      chords: [],
      accompaniment_tracks: [],
    }
    const onMoveNote = vi.fn()
    render(
      <JianpuScore
        score={longScore}
        selection={{ trackId: 'melody', noteIndex: null, chordIndex: null }}
        onSelectNote={vi.fn()}
        onSelectChord={vi.fn()}
        onAddNote={vi.fn()}
        onMoveNote={onMoveNote}
        onEditLyric={vi.fn()}
      />,
    )
    mockRect(screen.getByTestId('jianpu-row-1'), 360, 200)
    const note = screen.getByTestId('jianpu-note-4')
    firePointer(note, 'pointerdown', JIANPU_CONTENT_PAD, 60)
    firePointer(note, 'pointermove', JIANPU_CONTENT_PAD, 30)
    firePointer(note, 'pointerup', JIANPU_CONTENT_PAD, 30)
    const moved = callsOf<{ noteIndex: number; beat: number; pitch?: string }>(onMoveNote)[0]
    expect(moved.noteIndex).toBe(4)
    expect(moved.beat).toBe(4)
    expect(moved.pitch).toBe('E5')
  })

  it('歌词内联编辑提交', () => {
    const { props } = renderJianpu()
    const lyric = screen.getByLabelText('第 0 个音符歌词')
    fireEvent.change(lyric, { target: { value: '新' } })
    fireEvent.blur(lyric)
    expect(props.onEditLyric).toHaveBeenCalledWith(0, '新')
  })

  it('播放中只允许选中，不插入', () => {
    const { props } = renderJianpu({ disabled: true })
    mockRect(screen.getByTestId('jianpu-row-0'))
    firePointer(screen.getByTestId('jianpu-lane-melody'), 'pointerdown', JIANPU_CONTENT_PAD + 2.5 * JIANPU_BEAT_WIDTH, 40)
    expect(props.onAddNote).not.toHaveBeenCalled()
    firePointer(screen.getByTestId('jianpu-note-1'), 'pointerdown', JIANPU_CONTENT_PAD + JIANPU_BEAT_WIDTH, 40)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 1)
  })

  it('附点时值渲染附点（1.5 拍显示"1·"）', () => {
    const dottedScore: Score = {
      ...SCORE,
      melody: [
        { pitch: 'C4', beats: 1.5, lyric: '' },
        { pitch: 'E4', beats: 2.5, lyric: '' },
      ],
      chords: [],
      accompaniment_tracks: [],
    }
    render(<JianpuScore {...baseProps(dottedScore)} />)
    expect(screen.getByTestId('jianpu-note-0')).toHaveTextContent('1·')
  })

  it('小调谱面级数按关系大调显示（key=Am 时 A4 显示 6）', () => {
    const minorScore: Score = { ...SCORE, key: 'Am', melody: [{ pitch: 'A4', beats: 4, lyric: '' }], chords: [], accompaniment_tracks: [] }
    render(<JianpuScore {...baseProps(minorScore)} />)
    expect(screen.getByTestId('jianpu-note-0')).toHaveTextContent('6')
  })
})

describe('JianpuScore 键盘路径', () => {
  it('方向键移动选中、Delete 删除、Esc 取消选中', () => {
    const onDeleteNote = vi.fn()
    const onClearSelection = vi.fn()
    const props = baseProps(SCORE)
    const onSelectNote = vi.fn()
    render(
      <JianpuScore
        {...props}
        onSelectNote={onSelectNote}
        onDeleteNote={onDeleteNote}
        onClearSelection={onClearSelection}
        selection={{ trackId: 'melody', noteIndex: 1, chordIndex: null }}
      />,
    )
    const row = screen.getByTestId('jianpu-row-0')
    fireEvent.keyDown(row, { key: 'ArrowRight' })
    expect(onSelectNote).toHaveBeenCalledWith('melody', 2)
    fireEvent.keyDown(row, { key: 'ArrowLeft' })
    expect(onSelectNote).toHaveBeenCalledWith('melody', 0)
    fireEvent.keyDown(row, { key: 'Delete' })
    expect(onDeleteNote).toHaveBeenCalledWith('melody', 1)
    fireEvent.keyDown(row, { key: 'Escape' })
    expect(onClearSelection).toHaveBeenCalled()
  })

  it('键盘 Delete 与鼠标路径共用末音符守卫', () => {
    const onDeleteNote = vi.fn()
    const singleNoteScore: Score = {
      ...SCORE,
      melody: [{ pitch: 'C4', beats: 4, lyric: '' }],
      chords: [],
      accompaniment_tracks: [],
    }
    render(
      <JianpuScore
        {...baseProps(singleNoteScore)}
        onDeleteNote={onDeleteNote}
        selection={{ trackId: 'melody', noteIndex: 0, chordIndex: null }}
      />,
    )
    fireEvent.keyDown(screen.getByTestId('jianpu-row-0'), { key: 'Delete' })
    expect(onDeleteNote).not.toHaveBeenCalled()
    expect(screen.getByTestId('jianpu-key-hint')).toHaveTextContent('主旋律至少保留一个音符')
  })
})
