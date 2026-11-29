/**
 * 时间线本地监听（Web Audio）调度契约：#37 中途起播不重新淡入、#38 解码后统一起播基准、#39 onEnded 接线。
 *
 * 说明：jsdom 没有 Web Audio，这里用最小 Fake AudioContext 断言「调用契约」（调度时刻、
 * 自动化断点、onended 结算）。真实听感属于运行时待验证项。
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AudioProject, TimelineClip } from '@/features/timeline/types'
import {
  PLAY_PREROLL_SECONDS,
  TimelinePlayer,
  buildClipPlaybackPlan,
  useTimelinePlayer,
} from '@/features/timeline/playback'

interface ParamEvent {
  kind: 'set' | 'ramp'
  value: number
  time: number
}

class FakeParam {
  value = 0
  events: ParamEvent[] = []
  setValueAtTime(value: number, time: number): void {
    this.events.push({ kind: 'set', value, time })
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.events.push({ kind: 'ramp', value, time })
  }
}

class FakeGain {
  gain = new FakeParam()
  connect = vi.fn()
  disconnect = vi.fn()
}

class FakeSource {
  buffer: unknown = null
  onended: (() => void) | null = null
  started: Array<{ when: number; offset: number; duration: number }> = []
  connect = vi.fn()
  disconnect = vi.fn()
  stop = vi.fn(() => {
    this.onended?.()
  })
  start(when: number, offset: number, duration: number): void {
    this.started.push({ when, offset, duration })
  }
}

class FakeAnalyser {
  fftSize = 0
  connect = vi.fn()
  disconnect = vi.fn()
  getFloatTimeDomainData = vi.fn()
}

class FakeContext {
  currentTime = 0
  destination = {}
  sources: FakeSource[] = []
  gains: FakeGain[] = []
  resume = vi.fn(async () => undefined)
  close = vi.fn(async () => undefined)
  decodeAudioData = vi.fn(async () => ({ duration: 10 }) as unknown as AudioBuffer)
  createBufferSource(): FakeSource {
    const source = new FakeSource()
    this.sources.push(source)
    return source
  }
  createGain(): FakeGain {
    const gain = new FakeGain()
    this.gains.push(gain)
    return gain
  }
  createAnalyser(): FakeAnalyser {
    return new FakeAnalyser()
  }
}

/** 片段增益节点：master 是第一个 createGain，片段增益在其后 */
function clipGainParam(context: FakeContext): FakeParam {
  return context.gains[context.gains.length - 1].gain
}

function fixtureProject(clips: TimelineClip[], duration = 10): AudioProject {
  return {
    id: 'proj_1',
    title: '监听测试',
    sample_rate: 44100,
    created_at: '2026-11-01T00:00:00+08:00',
    updated_at: '2026-11-01T00:00:00+08:00',
    tracks: [
      {
        id: 'track_audio_1',
        name: '音频轨 1',
        type: 'audio',
        muted: false,
        solo: false,
        gain: 1,
        clips,
      },
    ],
    assets: [
      {
        id: 'asset_1',
        filename: 'a.wav',
        path: 'assets/asset_1.wav',
        duration,
        sample_rate: 44100,
        channels: 2,
      },
      {
        id: 'asset_2',
        filename: 'b.wav',
        path: 'assets/asset_2.wav',
        duration,
        sample_rate: 44100,
        channels: 2,
      },
    ],
  }
}

function makePlayer(options: { decodeCostSeconds?: number } = {}) {
  const context = new FakeContext()
  const decodeCost = options.decodeCostSeconds ?? 0
  const loadBuffer = vi.fn(async () => {
    // 模拟解码期间墙钟前进
    context.currentTime += decodeCost
    return { duration: 10 } as unknown as AudioBuffer
  })
  const player = new TimelinePlayer({
    createContext: () => context as unknown as AudioContext,
    loadBuffer,
  })
  return { player, context, loadBuffer }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('#38 解码完成后统一起播基准', () => {
  it('多片段串行解码耗时不再让 when 落到过去，片段间相对间隔保持', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 4, gain: 1, fade_in: 0, fade_out: 0 },
      { id: 'clip_2', asset_id: 'asset_2', start: 2, trim_in: 0, trim_out: 4, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    const { player, context } = makePlayer({ decodeCostSeconds: 0.3 })
    vi.useFakeTimers()

    await player.play(project)
    expect(context.sources).toHaveLength(2)
    const [first, second] = context.sources

    // 起播点必须晚于「当前墙钟」：解码 0.6s 后才取基准（current + 预滚动）
    expect(first.started[0].when).toBeGreaterThanOrEqual(context.currentTime)
    expect(first.started[0].when).toBeCloseTo(context.currentTime + PLAY_PREROLL_SECONDS, 5)
    // 相对间隔 = 片段 start 差（2s），与解码耗时无关
    expect(second.started[0].when - first.started[0].when).toBeCloseTo(2, 5)

    player.stop()
  })

  it('offset 落在片段内部时只调度剩余部分', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 1, trim_out: 5, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    const { player, context } = makePlayer()
    vi.useFakeTimers()

    await player.play(project, { offsetSeconds: 2 })
    const source = context.sources[0]
    // 片内偏移 = offset - start = 2 → bufferOffset = trim_in + 2
    expect(source.started[0].offset).toBeCloseTo(3, 5)
    expect(source.started[0].duration).toBeCloseTo(2, 5)

    player.stop()
  })
})

describe('#37 从片段中段起播不重新淡入', () => {
  it('淡入片段从中段起播时，起播瞬间增益即为满值', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 10, gain: 1, fade_in: 1, fade_out: 0 },
    ])
    const { player, context } = makePlayer()
    vi.useFakeTimers()

    await player.play(project, { offsetSeconds: 5 })
    const param = clipGainParam(context)
    // 第一条自动化事件必须是「起播即满值」，而不是旧的 setValueAtTime(0, when)
    expect(param.events.length).toBeGreaterThan(0)
    expect(param.events[0].kind).toBe('set')
    expect(param.events[0].value).toBeCloseTo(1, 5)
    // 所有事件都不应把增益拉回 0（不再有重新淡入的斜坡）
    expect(param.events.every((event) => event.value > 0.99)).toBe(true)

    player.stop()
  })

  it('片段起点起播时仍保留完整淡入曲线', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 10, gain: 1, fade_in: 1, fade_out: 0 },
    ])
    const { player, context } = makePlayer()
    vi.useFakeTimers()

    await player.play(project, { offsetSeconds: 0 })
    const param = clipGainParam(context)
    expect(param.events[0].value).toBeCloseTo(0, 5)
    expect(param.events.some((event) => event.kind === 'ramp' && event.value > 0.9)).toBe(true)

    player.stop()
  })
})

describe('#39 onEnded 接线', () => {
  it('所有 source 自然播完后回调 onEnded 一次且 playing 归位', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 4, gain: 1, fade_in: 0, fade_out: 0 },
      { id: 'clip_2', asset_id: 'asset_2', start: 0, trim_in: 0, trim_out: 3, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    const { player, context } = makePlayer()
    vi.useFakeTimers()
    const onEnded = vi.fn()

    await player.play(project, { onEnded })
    expect(player.playing).toBe(true)

    context.sources[0].onended?.()
    expect(onEnded).not.toHaveBeenCalled()
    context.sources[1].onended?.()
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(player.playing).toBe(false)

    // 重复触发不重复回调
    context.sources[1].onended?.()
    expect(onEnded).toHaveBeenCalledTimes(1)
  })

  it('手动 stop 不触发 onEnded', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 4, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    const { player } = makePlayer()
    vi.useFakeTimers()
    const onEnded = vi.fn()

    await player.play(project, { onEnded })
    player.stop()
    expect(onEnded).not.toHaveBeenCalled()
  })

  it('墙钟兜底：source 未回调时定时器仍收敛到结束', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 4, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    const { player } = makePlayer()
    vi.useFakeTimers()
    const onEnded = vi.fn()

    await player.play(project, { onEnded })
    expect(player.playing).toBe(true)
    // 4s 片段 + 预滚动 + 0.2s 余量
    vi.advanceTimersByTime(5000)
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(player.playing).toBe(false)
  })
})

describe('playback 计划纯函数', () => {
  it('按 start 升序、过滤静音轨', () => {
    const project = fixtureProject(
      [
        { id: 'clip_2', asset_id: 'asset_1', start: 5, trim_in: 0, trim_out: 1, gain: 1, fade_in: 0, fade_out: 0 },
        { id: 'clip_1', asset_id: 'asset_1', start: 1, trim_in: 0, trim_out: 1, gain: 1, fade_in: 0, fade_out: 0 },
      ],
      )
    project.tracks.push({
      id: 'track_audio_2',
      name: '静音轨',
      type: 'audio',
      muted: true,
      solo: false,
      gain: 1,
      clips: [{ id: 'clip_3', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 2, gain: 1, fade_in: 0, fade_out: 0 }],
    })
    const plans = buildClipPlaybackPlan(project)
    expect(plans.map((plan) => plan.clipId)).toEqual(['clip_1', 'clip_2'])
  })
})

describe('useTimelinePlayer 的 onEnded 接线（hook 层）', () => {
  it('自然结束后 playing=false 且电平归零', async () => {
    const project = fixtureProject([
      { id: 'clip_1', asset_id: 'asset_1', start: 0, trim_in: 0, trim_out: 1, gain: 1, fade_in: 0, fade_out: 0 },
    ])
    // hook 内部 new TimelinePlayer()（无注入点），因此这里用真实构造 + 伪造全局 AudioContext
    const context = new FakeContext()
    const originalAudioContext = window.AudioContext
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: function Fake() {
        return context
      },
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    })) as unknown as typeof fetch

    const hook = renderHook(() => useTimelinePlayer(project))
    await act(async () => {
      hook.result.current.play(0)
      await Promise.resolve()
    })
    await waitFor(() => expect(hook.result.current.playing).toBe(true))

    await act(async () => {
      context.sources.forEach((source) => source.onended?.())
    })
    expect(hook.result.current.playing).toBe(false)
    expect(hook.result.current.level).toBe(0)

    hook.unmount()
    globalThis.fetch = originalFetch
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: originalAudioContext,
    })
  })
})
