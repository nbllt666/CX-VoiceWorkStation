/**
 * 本地多轨监听（Web Audio）。
 *
 * - 播放计划为纯函数：只保留可听轨道（solo 优先）且时长为正的片段；
 * - 每个片段按 `[trim_in, trim_out)` 截取、按 `start` 定时、应用轨×片段增益与淡入淡出；
 * - 主增益 → AnalyserNode → 扬声器，AnalyserNode 用于电平显示；
 * - AudioContext 只在实际播放时创建，避免 jsdom / 测试环境 import 期副作用。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  effectiveGain,
  fadeAutomationPoints,
  fadeGainAt,
  isTrackAudible,
  clipDuration,
  roundSeconds,
} from './model'
import { projectAssetUrl } from './api'
import type { AudioProject, TimelineAsset, TimelineClip } from './types'

/** 素材全部解码完成后到实际起播的预滚动（秒）：给调度留余量，不参与对齐计算 */
export const PLAY_PREROLL_SECONDS = 0.1

export interface ClipPlaybackPlan {
  trackId: string
  trackName: string
  clipId: string
  assetId: string
  assetUrl: string
  start: number
  trimIn: number
  duration: number
  gain: number
  fadeIn: number
  fadeOut: number
}

/** 生成可播放片段计划（纯函数） */
export function buildClipPlaybackPlan(
  project: AudioProject,
  resolveAssetUrl: (asset: TimelineAsset) => string = (asset) => projectAssetUrl(project.id, asset.path),
): ClipPlaybackPlan[] {
  const plans: ClipPlaybackPlan[] = []
  project.tracks.forEach((track) => {
    if (!isTrackAudible(track, project.tracks)) return
    track.clips.forEach((clip) => {
      const asset = project.assets.find((item) => item.id === clip.asset_id)
      if (!asset) return
      const duration = clipDuration(clip)
      if (duration <= 0) return
      plans.push({
        trackId: track.id,
        trackName: track.name,
        clipId: clip.id,
        assetId: asset.id,
        assetUrl: resolveAssetUrl(asset),
        start: Math.max(0, clip.start),
        trimIn: Math.max(0, clip.trim_in),
        duration,
        gain: effectiveGain(track, clip),
        fadeIn: Math.max(0, clip.fade_in),
        fadeOut: Math.max(0, clip.fade_out),
      })
    })
  })
  return plans.sort((left, right) => left.start - right.start)
}

/** 播放计划总时长（秒） */
export function playbackDuration(plans: ClipPlaybackPlan[]): number {
  return plans.reduce((end, plan) => Math.max(end, plan.start + plan.duration), 0)
}

export interface TimelinePlayerDeps {
  createContext?: () => AudioContext
  loadBuffer?: (context: AudioContext, url: string) => Promise<AudioBuffer>
}

export interface PlayOptions {
  offsetSeconds?: number
  onEnded?: () => void
  onError?: (error: Error) => void
}

function defaultCreateContext(): AudioContext {
  const ctor =
    window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!ctor) throw new Error('当前环境不支持 Web Audio')
  return new ctor()
}

async function defaultLoadBuffer(context: AudioContext, url: string): Promise<AudioBuffer> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`音频加载失败（HTTP ${response.status}）`)
  const data = await response.arrayBuffer()
  return context.decodeAudioData(data)
}

export class TimelinePlayer {
  private readonly deps: Required<TimelinePlayerDeps>
  private context: AudioContext | null = null
  private sources: AudioBufferSourceNode[] = []
  private analyser: AnalyserNode | null = null
  private master: GainNode | null = null
  private endTimer: ReturnType<typeof setTimeout> | null = null
  private bufferCache = new Map<string, AudioBuffer>()
  private playingFlag = false
  /** 尚未自然播完的 source 数（全部归零即视为播放结束） */
  private pendingSources = 0
  /** 本轮播放是否已进入结束/停止终态，防止 onEnded 被重复触发 */
  private ended = true
  private onEndedCallback: (() => void) | null = null

  constructor(deps: TimelinePlayerDeps = {}) {
    this.deps = {
      createContext: deps.createContext ?? defaultCreateContext,
      loadBuffer: deps.loadBuffer ?? defaultLoadBuffer,
    }
  }

  get playing(): boolean {
    return this.playingFlag
  }

  async play(project: AudioProject, options: PlayOptions = {}): Promise<void> {
    this.stop()
    const plans = buildClipPlaybackPlan(project)
    if (plans.length === 0) throw new Error('工程没有可监听的片段（全部静音/非独奏/时长为 0）')

    const offset = Math.max(0, options.offsetSeconds ?? 0)
    const context = this.deps.createContext()
    this.context = context
    this.ended = false
    this.onEndedCallback = options.onEnded ?? null
    await context.resume?.()

    const master = context.createGain()
    master.gain.value = 1
    const analyser = context.createAnalyser()
    analyser.fftSize = 256
    master.connect(analyser)
    analyser.connect(context.destination)
    this.master = master
    this.analyser = analyser

    const duration = playbackDuration(plans)

    try {
      // 播放头之后的片段：先在内存里算好每个片段的起播偏移，便于整体预载
      const playable = plans
        .map((plan) => {
          const intoClip = Math.max(0, offset - plan.start)
          const playDuration = plan.duration - intoClip
          return { plan, intoClip, playDuration, bufferOffset: plan.trimIn + intoClip }
        })
        .filter((item) => item.playDuration > 0 && item.plan.start + item.plan.duration > offset)

      if (playable.length === 0) throw new Error('播放头之后没有可监听的片段')

      // 先全部解码，再统一取起播基准：串行解码耗时不再让后续片段的 when 落到过去
      const buffers = await Promise.all(
        playable.map((item) => this.loadBufferCached(item.plan.assetUrl)),
      )

      const startAt = context.currentTime + PLAY_PREROLL_SECONDS

      playable.forEach((item, index) => {
        const { plan, intoClip, playDuration, bufferOffset } = item
        const when = startAt + Math.max(0, plan.start - offset)
        const source = context.createBufferSource()
        source.buffer = buffers[index]
        const gainNode = context.createGain()
        gainNode.gain.value = 0
        // 淡变包络原点按「本次起播的片内偏移」重算，从片段中段起播不会重新淡入
        applyFadeAutomation(gainNode.gain, plan, when, intoClip)
        source.connect(gainNode)
        gainNode.connect(master)
        this.pendingSources += 1
        source.onended = () => {
          if (this.ended) return
          this.pendingSources -= 1
          if (this.pendingSources <= 0) this.finish()
        }
        source.start(when, bufferOffset, playDuration)
        this.sources.push(source)
      })

      this.playingFlag = true
      const remaining = Math.max(0, duration - offset)
      // 墙钟兜底：后台标签页节流导致 onended 迟到时仍能收敛到 stopped
      this.endTimer = setTimeout(() => this.finish(), (remaining + PLAY_PREROLL_SECONDS + 0.2) * 1000)
    } catch (error) {
      this.stop()
      const normalized = error instanceof Error ? error : new Error('本地监听失败')
      options.onError?.(normalized)
      throw normalized
    }
  }

  /** 自然播完：先摘监听再停止，避免 source.stop() 触发 onended 造成递归 */
  private finish(): void {
    if (this.ended) return
    this.ended = true
    const callback = this.onEndedCallback
    this.onEndedCallback = null
    this.stop()
    callback?.()
  }

  stop(): void {
    this.ended = true
    this.onEndedCallback = null
    if (this.endTimer) {
      clearTimeout(this.endTimer)
      this.endTimer = null
    }
    this.sources.forEach((source) => {
      source.onended = null
      try {
        source.stop()
        source.disconnect()
      } catch {
        // 已结束的 source 再次 stop 会抛错，忽略
      }
    })
    this.sources = []
    this.pendingSources = 0
    this.master?.disconnect()
    this.analyser?.disconnect()
    this.master = null
    this.analyser = null
    const context = this.context
    this.context = null
    if (context) {
      void context.close().catch(() => undefined)
    }
    this.playingFlag = false
  }

  /** 当前输出电平（0..1，RMS ×2 近似） */
  getLevel(): number {
    if (!this.analyser) return 0
    const data = new Float32Array(this.analyser.fftSize)
    this.analyser.getFloatTimeDomainData(data)
    let sum = 0
    for (let index = 0; index < data.length; index += 1) sum += data[index] * data[index]
    const rms = Math.sqrt(sum / data.length)
    return Math.min(1, rms * 2)
  }

  private async loadBufferCached(url: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(url)
    if (cached) return cached
    const context = this.context
    if (!context) throw new Error('AudioContext 未初始化')
    const buffer = await this.deps.loadBuffer(context, url)
    this.bufferCache.set(url, buffer)
    return buffer
  }
}

/**
 * 把片段淡入淡出写入 GainNode 自动化曲线（线性）。
 *
 * `intoFrom` 为本次起播点在片段内部的时间偏移（从片段中段起播时 > 0）：
 * 自动化断点整体左移 `intoFrom` 后裁剪到 `>= 0`，并在起播瞬间写入 `fadeGainAt(clip, intoFrom)`，
 * 因此从片段内部起播不会重新淡入；淡出仍在正确的片段时刻衰减。
 */
export function applyFadeAutomation(
  gain: AudioParam,
  plan: ClipPlaybackPlan,
  when: number,
  intoFrom = 0,
): void {
  const clip: TimelineClip = {
    id: plan.clipId,
    asset_id: plan.assetId,
    start: plan.start,
    trim_in: plan.trimIn,
    trim_out: plan.trimIn + plan.duration,
    gain: plan.gain,
    fade_in: plan.fadeIn,
    fade_out: plan.fadeOut,
  }
  const from = Math.max(0, intoFrom)
  const startValue = Math.max(0, plan.gain * fadeGainAt(clip, from))
  const points = fadeAutomationPoints(clip)
    .map((point) => ({ time: roundSeconds(point.time - from), value: point.value }))
    .filter((point) => point.time >= 0)

  if (points.length === 0) {
    gain.setValueAtTime(startValue, when)
    return
  }

  if (points[0].time > 0) {
    gain.setValueAtTime(startValue, when)
    points.forEach((point) => {
      gain.linearRampToValueAtTime(Math.max(0, plan.gain * point.value), when + point.time)
    })
    return
  }

  gain.setValueAtTime(startValue, when)
  points.slice(1).forEach((point) => {
    gain.linearRampToValueAtTime(Math.max(0, plan.gain * point.value), when + point.time)
  })
}

export interface TimelinePlayerState {
  playing: boolean
  level: number
  error: string | null
  play: (offsetSeconds?: number) => void
  stop: () => void
}

/** React 绑定：播放/停止 + 电平轮询 */
export function useTimelinePlayer(project: AudioProject | null): TimelinePlayerState {
  const playerRef = useRef<TimelinePlayer | null>(null)
  const meterRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [playing, setPlaying] = useState(false)
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const clearMeter = useCallback(() => {
    if (meterRef.current) {
      clearInterval(meterRef.current)
      meterRef.current = null
    }
  }, [])

  const stop = useCallback(() => {
    clearMeter()
    playerRef.current?.stop()
    playerRef.current = null
    setPlaying(false)
    setLevel(0)
  }, [clearMeter])

  const play = useCallback(
    (offsetSeconds = 0) => {
      if (!project) return
      stop()
      const player = new TimelinePlayer()
      playerRef.current = player
      setError(null)
      void player
        .play(project, {
          offsetSeconds,
          // 自然播完：清轮询与电平，状态回到 stopped，避免按钮卡在「停止监听」
          onEnded: () => {
            clearMeter()
            if (playerRef.current === player) playerRef.current = null
            setPlaying(false)
            setLevel(0)
          },
        })
        .then(() => {
          setPlaying(true)
          clearMeter()
          meterRef.current = setInterval(() => setLevel(player.getLevel()), 120)
        })
        .catch((cause: unknown) => {
          clearMeter()
          if (playerRef.current === player) playerRef.current = null
          setPlaying(false)
          setLevel(0)
          setError(cause instanceof Error ? cause.message : '本地监听不可用')
        })
    },
    [clearMeter, project, stop],
  )

  useEffect(
    () => () => {
      clearMeter()
      playerRef.current?.stop()
      playerRef.current = null
    },
    [clearMeter],
  )

  return { playing, level, error, play, stop }
}
