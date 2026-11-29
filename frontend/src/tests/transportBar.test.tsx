import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TransportBar } from '@/features/compose/TransportBar'
import type { TransportState } from '@/features/compose/music/playback'
import { useUiStore } from '@/stores/uiStore'

function makeTransport(overrides: Partial<TransportState> = {}): TransportState {
  return {
    source: 'preview',
    playing: false,
    loop: false,
    beat: 1.25,
    totalBeats: 8,
    loopStart: 0,
    loopEnd: 8,
    bpm: 120,
    follow: true,
    error: null,
    getBeat: () => 1.25,
    subscribeBeat: () => () => undefined,
    play: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    toggleLoop: vi.fn(),
    setLoopRange: vi.fn(),
    seek: vi.fn(),
    jumpBeats: vi.fn(),
    setBpm: vi.fn(),
    toggleFollow: vi.fn(),
    exitMaster: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('TransportBar（共享走带）', () => {
  it('播放/暂停、停止、循环、跟随与 BPM 都转发到共享 transport', () => {
    const transport = makeTransport()
    const onBpmCommit = vi.fn()
    render(<TransportBar transport={transport} onBpmCommit={onBpmCommit} />)

    fireEvent.click(screen.getByRole('button', { name: '播放' }))
    expect(transport.play).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(transport.stop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '循环' }))
    expect(transport.toggleLoop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '谱面跟随播放' }))
    expect(transport.toggleFollow).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '90' } })
    fireEvent.blur(screen.getByLabelText('BPM'))
    expect(transport.setBpm).toHaveBeenCalledWith(90)
    // 走带 BPM 提交后写回草稿（由上层经命令总线发送 set_bpm）
    expect(onBpmCommit).toHaveBeenCalledWith(90)

    // 超出本地试听范围时按 30–300 收敛，避免走带与命令值不一致
    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '320' } })
    fireEvent.blur(screen.getByLabelText('BPM'))
    expect(transport.setBpm).toHaveBeenLastCalledWith(300)
    expect(onBpmCommit).toHaveBeenLastCalledWith(300)

    fireEvent.change(screen.getByLabelText('拍位跳转'), { target: { value: '4' } })
    expect(transport.seek).toHaveBeenCalledWith(4)
  })

  it('BPM 未编辑直接失焦时原样回填，不提交命令', () => {
    const transport = makeTransport({ bpm: 400 })
    const onBpmCommit = vi.fn()
    render(<TransportBar transport={transport} onBpmCommit={onBpmCommit} />)

    fireEvent.focus(screen.getByLabelText('BPM'))
    fireEvent.blur(screen.getByLabelText('BPM'))
    expect(transport.setBpm).not.toHaveBeenCalled()
    expect(onBpmCommit).not.toHaveBeenCalled()
    expect(screen.getByLabelText('BPM')).toHaveValue(400)
  })

  it('分数 BPM 的有效编辑仍会提交（不被等值守卫吞掉）', () => {
    const transport = makeTransport({ bpm: 90.4 })
    const onBpmCommit = vi.fn()
    render(<TransportBar transport={transport} onBpmCommit={onBpmCommit} />)

    fireEvent.change(screen.getByLabelText('BPM'), { target: { value: '90' } })
    fireEvent.blur(screen.getByLabelText('BPM'))
    expect(transport.setBpm).toHaveBeenCalledWith(90)
    expect(onBpmCommit).toHaveBeenCalledWith(90)
  })

  it('循环开启时显示区间输入并提交 setLoopRange；播放错误可读', () => {
    const transport = makeTransport({
      loop: true,
      playing: true,
      error: '音频不可用',
    })
    render(<TransportBar transport={transport} />)

    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument()
    expect(screen.getByLabelText('循环起点')).toHaveValue(0)
    expect(screen.getByLabelText('循环终点')).toHaveValue(8)
    fireEvent.change(screen.getByLabelText('循环终点'), { target: { value: '6' } })
    expect(transport.setLoopRange).toHaveBeenCalledWith(0, 6)

    expect(screen.getByText('音频不可用')).toBeInTheDocument()
  })

  it('成品音源显示徽标、锁定 BPM，并可回到本地预览', () => {
    const transport = makeTransport({ source: 'master', bpm: 90 })
    render(<TransportBar transport={transport} />)

    expect(screen.getByTestId('transport-master-badge')).toBeInTheDocument()
    expect(screen.getByText('成品试听')).toBeInTheDocument()
    expect(screen.getByLabelText('BPM')).toBeDisabled()
    expect(screen.getByText('成品音频（合成结果）')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '回到本地预览' }))
    expect(transport.exitMaster).toHaveBeenCalledTimes(1)
  })
})
