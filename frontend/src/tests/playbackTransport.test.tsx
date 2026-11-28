/**
 * 本地预览调度：守护「旋律与伴奏同拍」必须走复音合成器。
 *
 * Tone 在测试环境无 AudioContext，故以模块 mock 断言调度形状（同拍两次起音、停止释放）。
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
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

import { useTransport } from '@/features/compose/music/playback'

const SAME_BEAT_SCORE: Score = {
  title: '同拍预览',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 1 }],
  chords: [{ chord: 'C', beats: 1 }],
  accompaniment_tracks: [
    {
      id: 'trk_piano',
      name: '钢琴',
      program: 0,
      mode: 'auto',
      events: [{ pitch: 'C3', beats: 1, offset: 0 }],
    },
  ],
}

describe('useTransport 本地预览（复音调度）', () => {
  it('同一拍的旋律与伴奏各触发一次起音', async () => {
    const { result, unmount } = renderHook(() => useTransport(SAME_BEAT_SCORE))

    await act(async () => {
      result.current.play()
      await Promise.resolve()
    })

    await waitFor(() => expect(triggerAttackRelease).toHaveBeenCalledTimes(2))
    expect(triggerAttackRelease.mock.calls.map((call) => call[2])).toEqual(['+0.000', '+0.000'])
    expect(result.current.playing).toBe(true)
    expect(result.current.error).toBeNull()

    unmount()
    expect(dispose).toHaveBeenCalled()
  })
})
