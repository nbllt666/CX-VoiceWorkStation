import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { StaffScore } from '@/features/compose/StaffScore'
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

function mockRect(element: Element, width = 560, height = 300): void {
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

  it('点击空白按拍位插入音符；点击音符选中', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    // 1 拍 = 480/8=60px；x=224 → 3 拍空白；音高由纵向位置决定（y=28 → C#5）
    firePointer(hit, 'pointerdown', 224, 28)
    expect(props.onAddNote).toHaveBeenCalledWith({
      trackId: 'melody',
      beat: 3,
      pitch: 'C#5',
      beats: 1,
    })
    // x=164 → 2 拍命中第 2 个音符（E4，notes=2 拍一格）
    firePointer(hit, 'pointerdown', 164, 28)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 1)
  })

  it('拖动音符发出 move_note 映射', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    firePointer(hit, 'pointerdown', 164, 28)
    firePointer(hit, 'pointermove', 284, 52)
    firePointer(hit, 'pointerup', 284, 52)
    expect(props.onMoveNote).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: 'melody', noteIndex: 1, beat: 4 }),
    )
  })

  it('打击乐轨点击映射鼓键；命中已有鼓点选中', () => {
    const { props } = renderStaff()
    const hit = screen.getByTestId('staff-row-hit-0')
    mockRect(hit)
    // 伴奏轨起始 y≈126；打击乐点击 → drumKeyFromY
    firePointer(hit, 'pointerdown', 104, 168)
    expect(props.onAddNote).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: 'trk_drum', beat: 1 }),
    )
    firePointer(hit, 'pointerdown', 44, 168)
    expect(props.onSelectNote).toHaveBeenCalledWith('trk_drum', 0)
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

    // 空白点击 → 只定位，不新增
    firePointer(hit, 'pointerdown', 224, 28)
    expect(props.onAddNote).not.toHaveBeenCalled()
    expect(onSeek).toHaveBeenCalledWith(3)

    // 点击已有音符 → 仍可选中，但不会进入拖动
    firePointer(hit, 'pointerdown', 164, 28)
    expect(props.onSelectNote).toHaveBeenCalledWith('melody', 1)
    firePointer(hit, 'pointermove', 284, 52)
    firePointer(hit, 'pointerup', 284, 52)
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
})
