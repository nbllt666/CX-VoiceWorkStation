/**
 * 成品试听：草稿 → 提交歌曲关联的持久化，以及走带从本地预览切到成品音频的播放语义。
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Score } from '@/api/types'
import { useTransport } from '@/features/compose/music/playback'
import type { MasterAudition } from '@/features/compose/music/playback'
import { useAuditionStore } from '@/stores/auditionStore'

const SCORE: Score = {
  title: '成品试听',
  bpm: 120,
  melody: [{ pitch: 'C4', beats: 4 }],
  chords: [{ chord: 'C', beats: 4 }],
  accompaniment_tracks: [],
}

interface FakeAudio {
  src: string
  currentTime: number
  ended: boolean
  preload: string
  paused: boolean
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
}

const audioInstances: FakeAudio[] = []

class FakeAudioElement implements FakeAudio {
  src: string
  currentTime = 0
  ended = false
  preload = ''
  paused = true
  play = vi.fn(async () => {
    this.paused = false
  })
  pause = vi.fn(() => {
    this.paused = true
  })

  constructor(src?: string) {
    this.src = src ?? ''
    audioInstances.push(this)
  }
}

beforeEach(() => {
  audioInstances.length = 0
  vi.stubGlobal('Audio', FakeAudioElement)
  window.localStorage.clear()
  useAuditionStore.setState({ submitted: {}, dismissed: {} })
})

describe('auditionStore（草稿 → 成品关联）', () => {
  it('记录提交歌曲并持久化；退回预览后记录 dismissed', () => {
    useAuditionStore.getState().recordSubmit('draft-1', { songId: 'song-1', bpm: 96 })
    expect(useAuditionStore.getState().submitted['draft-1']).toEqual({
      songId: 'song-1',
      bpm: 96,
    })
    const stored = JSON.parse(window.localStorage.getItem('vws.compose.masterAudition.v1') ?? '{}')
    expect(stored.submitted['draft-1'].songId).toBe('song-1')

    useAuditionStore.getState().dismiss('draft-1', 'song-1')
    expect(useAuditionStore.getState().dismissed['draft-1']).toBe('song-1')
    expect(
      JSON.parse(window.localStorage.getItem('vws.compose.masterAudition.v1') ?? '{}').dismissed[
        'draft-1'
      ],
    ).toBe('song-1')
  })
})

describe('useTransport 成品音源', () => {
  it('成品音源使用提交时的 BPM，播放走音频元素而不是本地合成器', async () => {
    const exit = vi.fn()
    const { result, unmount } = renderHook(() =>
      useTransport(SCORE, { url: '/api/audio-files/songs/song-1/final.wav', bpm: 60, exit }),
    )

    expect(result.current.source).toBe('master')
    expect(result.current.bpm).toBe(60)

    await act(async () => {
      result.current.play()
      await Promise.resolve()
    })

    await waitFor(() => expect(result.current.playing).toBe(true))
    const audio = audioInstances[0]
    expect(audio.src).toBe('/api/audio-files/songs/song-1/final.wav')
    expect(audio.play).toHaveBeenCalledTimes(1)

    act(() => result.current.stop())
    expect(audio.pause).toHaveBeenCalled()
    expect(audio.currentTime).toBe(0)
    expect(result.current.playing).toBe(false)

    act(() => result.current.exitMaster())
    expect(exit).toHaveBeenCalledTimes(1)

    unmount()
  })

  it('成品音源切回本地预览时回到起点', async () => {
    const { result, rerender } = renderHook(
      ({ master }: { master: MasterAudition | null }) => useTransport(SCORE, master),
      {
        initialProps: {
          master: {
            url: '/api/audio-files/songs/song-1/final.wav',
            bpm: 60,
            exit: vi.fn(),
          } as MasterAudition | null,
        },
      },
    )

    await act(async () => {
      result.current.play()
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.playing).toBe(true))

    rerender({ master: null })
    await waitFor(() => expect(result.current.playing).toBe(false))
    expect(result.current.source).toBe('preview')
    expect(result.current.beat).toBe(0)
  })
})

describe('useTransport 走带 BPM', () => {
  it('改 BPM 立即生效；草稿 BPM 更新后不再保留本地覆盖', () => {
    const { result, rerender } = renderHook(
      ({ score }: { score: Score }) => useTransport(score),
      { initialProps: { score: SCORE } },
    )

    act(() => result.current.setBpm(90))
    expect(result.current.bpm).toBe(90)

    // 命令成功写回草稿（score.bpm 变化）后，走带跟随草稿值
    rerender({ score: { ...SCORE, bpm: 90 } })
    expect(result.current.bpm).toBe(90)

    // 草稿再变（撤销/切换草稿）时走带同步，而不是停在旧覆盖值
    rerender({ score: { ...SCORE, bpm: 110 } })
    expect(result.current.bpm).toBe(110)
  })
})
