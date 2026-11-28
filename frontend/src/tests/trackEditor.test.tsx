import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccompanimentTrack } from '@/api/types'
import { TrackEditor } from '@/features/compose/TrackEditor'
import { useUiStore } from '@/stores/uiStore'

const TRACKS: AccompanimentTrack[] = [
  {
    id: 'trk_piano',
    name: '钢琴',
    program: 0,
    mode: 'auto',
    style: 'block_chords',
    volume: 100,
    pan: 64,
    events: [],
  },
  {
    id: 'trk_drum',
    name: '鼓组',
    program: -1,
    mode: 'auto',
    style: 'rock_4beat',
    volume: 90,
    pan: 64,
    events: [],
  },
]

function handlers() {
  return {
    onSelectTrack: vi.fn(),
    onAddTrack: vi.fn(),
    onRemoveTrack: vi.fn(),
    onRenameTrack: vi.fn(),
    onSetInstrument: vi.fn(),
    onSetMode: vi.fn(),
    onArrange: vi.fn(),
    onSetMix: vi.fn(),
    onAddDrumHit: vi.fn(),
  }
}

function renderEditor() {
  const h = handlers()
  const view = render(
    <TrackEditor
      tracks={TRACKS}
      selectedTrackId="trk_piano"
      {...h}
    />,
  )
  return { h, view }
}

beforeEach(() => {
  vi.clearAllMocks()
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('TrackEditor 轨道操作', () => {
  it('GM 128 分组选择：16 个 optgroup，切换音色发命令', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    const select = within(row).getByLabelText('音色')
    expect(select.querySelectorAll('optgroup')).toHaveLength(16)
    fireEvent.change(select, { target: { value: '48' } })
    expect(h.onSetInstrument).toHaveBeenCalledWith('trk_piano', 48)
  })

  it('auto/manual 切换、编排、独奏/静音、删除', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    fireEvent.change(within(row).getByLabelText('模式'), { target: { value: 'manual' } })
    expect(h.onSetMode).toHaveBeenCalledWith('trk_piano', 'manual')

    fireEvent.click(within(row).getByRole('button', { name: '编排' }))
    expect(h.onArrange).toHaveBeenCalledWith('trk_piano', 'block_chords')

    fireEvent.click(within(row).getByRole('button', { name: '独奏' }))
    expect(within(row).getByRole('button', { name: '独奏' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(row).getByRole('button', { name: '静音' }))
    expect(within(row).getByRole('button', { name: '静音' })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(within(row).getByRole('button', { name: '删除轨道' }))
    expect(h.onRemoveTrack).toHaveBeenCalledWith('trk_piano')
    expect(h.onSelectTrack).not.toHaveBeenCalled()
    fireEvent.click(within(row).getByRole('button', { name: /钢琴/ }))
    expect(h.onSelectTrack).toHaveBeenCalledWith('trk_piano')
  })

  it('打击乐轨展示鼓键并插入鼓点', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_drum')
    const drum = within(row).getByLabelText('鼓键')
    expect(drum).toHaveValue('kick')
    fireEvent.click(within(row).getByRole('button', { name: '插入鼓点' }))
    expect(h.onAddDrumHit).toHaveBeenCalledWith('trk_drum', 'kick')
  })

  it('音量滑杆 300ms 防抖后只提交一次', () => {
    vi.useFakeTimers()
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    const slider = within(row).getAllByRole('slider')[0]
    fireEvent.change(slider, { target: { value: '90' } })
    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(h.onSetMix).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(h.onSetMix).toHaveBeenCalledTimes(1)
    expect(h.onSetMix).toHaveBeenCalledWith('trk_piano', { volume: 90, pan: 64 })
    vi.useRealTimers()
  })

  it('重命名轨道：铅笔按钮进入编辑，Enter 提交新名称', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    fireEvent.click(within(row).getByRole('button', { name: '重命名' }))
    const input = within(row).getByLabelText('轨道新名称')
    expect(input).toHaveValue('钢琴')
    expect(input).toHaveAttribute('maxlength', '40')
    fireEvent.change(input, { target: { value: '电钢琴' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(h.onRenameTrack).toHaveBeenCalledTimes(1)
    expect(h.onRenameTrack).toHaveBeenCalledWith('trk_piano', '电钢琴')
  })

  it('重命名轨道：Esc 取消不提交', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    fireEvent.click(within(row).getByRole('button', { name: '重命名' }))
    const input = within(row).getByLabelText('轨道新名称')
    fireEvent.change(input, { target: { value: '电钢琴' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(h.onRenameTrack).toHaveBeenCalledTimes(0)
    expect(within(row).getByText('钢琴')).toBeInTheDocument()
  })

  it('重命名轨道：失焦取消（不隐式保存）', () => {
    const { h } = renderEditor()
    const row = screen.getByTestId('track-row-trk_piano')
    fireEvent.click(within(row).getByRole('button', { name: '重命名' }))
    const input = within(row).getByLabelText('轨道新名称')
    fireEvent.change(input, { target: { value: '电钢琴' } })
    fireEvent.blur(input)
    expect(h.onRenameTrack).toHaveBeenCalledTimes(0)
    expect(within(row).getByText('钢琴')).toBeInTheDocument()
  })

  it('主旋律可重命名', () => {
    const { h } = renderEditor()
    fireEvent.click(screen.getByTestId('rename-melody'))
    const input = screen.getByLabelText('轨道新名称')
    fireEvent.change(input, { target: { value: '主唱' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(h.onRenameTrack).toHaveBeenCalledTimes(1)
    expect(h.onRenameTrack).toHaveBeenCalledWith('melody', '主唱')
  })

  it('新增轨道表单提交默认音色与节奏型', () => {
    const { h } = renderEditor()
    fireEvent.click(screen.getByRole('button', { name: '新增轨道' }))
    fireEvent.click(screen.getAllByRole('button', { name: '新增轨道' }).at(-1) as HTMLElement)
    expect(h.onAddTrack).toHaveBeenCalledWith(
      expect.objectContaining({ program: 0, mode: 'auto', style: 'block_chords' }),
    )
  })

  it('无轨道时仍显示主旋律行与新增轨道入口', () => {
    render(
      <TrackEditor
        tracks={[]}
        selectedTrackId={null}
        {...handlers()}
      />,
    )
    expect(screen.getByText(/暂无轨道/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增轨道' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /主旋律/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建草稿' })).not.toBeInTheDocument()
  })

  it('无草稿时空态提示先新建草稿', () => {
    render(
      <TrackEditor
        tracks={[]}
        hasDraft={false}
        selectedTrackId={null}
        {...handlers()}
      />,
    )
    expect(screen.getByText(/尚未新建草稿/)).toBeInTheDocument()
    expect(screen.getByText(/先新建草稿/)).toBeInTheDocument()
  })
})
