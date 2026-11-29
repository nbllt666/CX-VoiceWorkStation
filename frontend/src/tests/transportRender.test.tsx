/**
 * #30 走带渲染扇出守卫：10 Hz 拍位不得让整个 Provider 子树重渲染。
 *
 * 断言形状：
 * - 只读控制面（`playing` 等）的消费者在播放 tick 期间**渲染次数不增长**；
 * - 显式订阅拍位的消费者（`useTransportBeat`）随 tick 更新。
 *
 * 反证：把 `useTransport` 的 `beat` 改回 `useState` 并放进返回值，本用例会因
 * `controlRenders` 随 tick 增长而失败。
 */
import { createContext, useContext } from 'react'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'

const triggerAttackRelease = vi.fn()
const dispose = vi.fn()
const start = vi.fn().mockResolvedValue(undefined)

vi.mock('tone', () => {
  class PolySynth {
    toDestination() {
      return this
    }
    triggerAttackRelease(...args: unknown[]) {
      triggerAttackRelease(...args)
    }
    dispose() {
      dispose()
    }
  }
  class Synth {}
  return { start, PolySynth, Synth }
})

import { useTransport, useTransportBeat } from '@/features/compose/music/playback'
import type { TransportState } from '@/features/compose/music/playback'

const SCORE: Score = {
  title: '渲染扇出守卫',
  bpm: 120,
  melody: [
    { pitch: 'C4', beats: 1 },
    { pitch: 'D4', beats: 1 },
    { pitch: 'E4', beats: 1 },
    { pitch: 'F4', beats: 1 },
    { pitch: 'G4', beats: 1 },
    { pitch: 'A4', beats: 1 },
    { pitch: 'B4', beats: 1 },
    { pitch: 'C5', beats: 1 },
  ],
  chords: [{ chord: 'C', beats: 8 }],
  accompaniment_tracks: [],
}

const TransportCtx = createContext<TransportState | null>(null)

let controlRenders = 0
let beatRenders = 0
let lastBeat = -1

function ControlConsumer() {
  const transport = useContext(TransportCtx)
  controlRenders += 1
  return <span data-testid="control">{transport ? String(transport.playing) : 'none'}</span>
}

function BeatConsumer() {
  const transport = useContext(TransportCtx)
  const beat = useTransportBeat(transport)
  beatRenders += 1
  lastBeat = beat
  return <span data-testid="beat">{beat.toFixed(2)}</span>
}

function Harness() {
  const transport = useTransport(SCORE)
  return (
    <TransportCtx.Provider value={transport}>
      <ControlConsumer />
      <BeatConsumer />
      <button type="button" onClick={transport.play}>
        play
      </button>
    </TransportCtx.Provider>
  )
}

beforeEach(() => {
  controlRenders = 0
  beatRenders = 0
  lastBeat = -1
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('#30 走带拍位订阅化', () => {
  it('播放 tick 期间只有拍位订阅者重渲染，控制面消费者不重渲染', async () => {
    render(<Harness />)
    const initialControl = controlRenders
    expect(initialControl).toBeGreaterThan(0)

    await act(async () => {
      screen.getByRole('button', { name: 'play' }).click()
      await Promise.resolve()
    })
    expect(screen.getByTestId('control')).toHaveTextContent('true')

    // 播放开始后锁定基线：之后 500ms 内只应发生拍位订阅者的重渲染
    const controlAfterPlay = controlRenders
    const beatAfterPlay = beatRenders

    await act(async () => {
      vi.advanceTimersByTime(500)
    })

    expect(controlRenders).toBe(controlAfterPlay)
    expect(beatRenders).toBeGreaterThan(beatAfterPlay)
    // 500ms @120BPM ≈ 1 拍
    expect(lastBeat).toBeGreaterThan(0.5)

    act(() => {
      vi.advanceTimersByTime(4000)
    })
  })

  it('context value 在 tick 之间保持同一引用', async () => {
    const seen: TransportState[] = []
    function RefProbe() {
      const transport = useContext(TransportCtx)
      if (transport) seen.push(transport)
      return null
    }
    function ProbeHarness() {
      const transport = useTransport(SCORE)
      return (
        <TransportCtx.Provider value={transport}>
          <RefProbe />
          <BeatConsumer />
          <button type="button" onClick={transport.play}>
            play
          </button>
        </TransportCtx.Provider>
      )
    }

    render(<ProbeHarness />)
    await act(async () => {
      screen.getByRole('button', { name: 'play' }).click()
      await Promise.resolve()
    })
    const beforeTick = seen[seen.length - 1]
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    expect(seen[seen.length - 1]).toBe(beforeTick)
    // 但拍位确实前进了
    expect(lastBeat).toBeGreaterThan(0)

    act(() => {
      vi.advanceTimersByTime(4000)
    })
  })
})
