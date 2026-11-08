import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TransportBar } from '@/features/compose/TransportBar'
import type { TransportState } from '@/features/compose/music/playback'
import { useUiStore } from '@/stores/uiStore'

function makeTransport(overrides: Partial<TransportState> = {}): TransportState {
  return {
    playing: false,
    loop: false,
    beat: 1.25,
    totalBeats: 8,
    loopStart: 0,
    loopEnd: 8,
    bpm: 120,
    pendingBpm: null,
    follow: true,
    error: null,
    notice: null,
    play: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    toggleLoop: vi.fn(),
    setLoopRange: vi.fn(),
    seek: vi.fn(),
    jumpBeats: vi.fn(),
    setBpm: vi.fn(),
    toggleFollow: vi.fn(),
    clearNotice: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  useUiStore.setState({ language: 'zh-CN', theme: 'dark', shortcuts: {} })
})

describe('TransportBar（共享走带）', () => {
  it('播放/暂停、停止、循环、跟随与 BPM 都转发到共享 transport', () => {
    const transport = makeTransport()
    render(<TransportBar transport={transport} />)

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

    fireEvent.change(screen.getByLabelText('拍位跳转'), { target: { value: '4' } })
    expect(transport.seek).toHaveBeenCalledWith(4)
  })

  it('循环开启时显示区间输入并提交 setLoopRange；播放中错误/提示可读', () => {
    const transport = makeTransport({
      loop: true,
      playing: true,
      error: '音频不可用',
      notice: 'BPM 已记录，停止后生效',
      pendingBpm: 90,
    })
    render(<TransportBar transport={transport} />)

    expect(screen.getByRole('button', { name: '暂停' })).toBeInTheDocument()
    expect(screen.getByLabelText('循环起点')).toHaveValue(0)
    expect(screen.getByLabelText('循环终点')).toHaveValue(8)
    fireEvent.change(screen.getByLabelText('循环终点'), { target: { value: '6' } })
    expect(transport.setLoopRange).toHaveBeenCalledWith(0, 6)

    expect(screen.getByText('音频不可用')).toBeInTheDocument()
    expect(screen.getByText('BPM 已记录，停止后生效')).toBeInTheDocument()
    expect(screen.getByText('播放中，停止后应用 90 BPM')).toBeInTheDocument()
  })
})
