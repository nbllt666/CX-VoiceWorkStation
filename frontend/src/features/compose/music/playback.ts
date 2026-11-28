/**
 * 走带音源（Tone.js 本地预览 / 合成成品音频，动态加载避免测试环境在 import 期创建 AudioContext）。
 *
 * 本地预览仅用于快速试听；提交合成且任务完成后，由 TransportProvider 注入成品音源，
 * 同一走带切换为播放 `audio_url`（拍位↔秒沿用同一 BPM）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Score } from '@/api/types'
import { clamp, drumPitchToPitchName, pitchToFrequency } from './pitch'
import { scoreTotalBeats } from './scoreLayout'

export type PlaybackSource = 'melody' | 'accompaniment'

export interface PlaybackEvent {
  beat: number
  beats: number
  pitch: string
  frequency: number
  source: PlaybackSource
  trackId?: string
}

export function buildPlaybackPlan(score: Score | null | undefined): PlaybackEvent[] {
  if (!score) return []
  const events: PlaybackEvent[] = []
  let cursor = 0
  ;(score.melody ?? []).forEach((note) => {
    const frequency = pitchToFrequency(note.pitch)
    if (frequency > 0) {
      events.push({
        beat: cursor,
        beats: Math.max(0.05, note.beats),
        pitch: note.pitch,
        frequency,
        source: 'melody',
      })
    }
    cursor += Math.max(0, note.beats)
  })
  ;(score.accompaniment_tracks ?? []).forEach((track) => {
    ;(track.events ?? []).forEach((event) => {
      const pitch = track.program === -1 ? drumPitchToPitchName(event.pitch) : event.pitch
      const frequency = pitchToFrequency(pitch)
      if (frequency > 0) {
        events.push({
          beat: event.offset,
          beats: Math.max(0.05, event.beats),
          pitch,
          frequency,
          source: 'accompaniment',
          trackId: track.id,
        })
      }
    })
  })
  return events.sort((left, right) => left.beat - right.beat)
}

export interface TransportState {
  /** 当前音源：本地合成预览 / 已合成的成品音频 */
  source: 'preview' | 'master'
  playing: boolean
  loop: boolean
  beat: number
  totalBeats: number
  loopStart: number
  loopEnd: number
  /** 当前音源实际生效的 BPM（成品音源为提交合成时的 BPM） */
  bpm: number
  follow: boolean
  error: string | null
  play: () => void
  pause: () => void
  stop: () => void
  toggleLoop: () => void
  setLoopRange: (start: number, end: number) => void
  seek: (beat: number) => void
  jumpBeats: (delta: number) => void
  setBpm: (bpm: number) => void
  toggleFollow: () => void
  /** 退出成品试听，回到本地预览（非成品音源时为空操作） */
  exitMaster: () => void
}

/** 成品试听源：由 TransportProvider 依据「草稿 → 已提交歌曲」与任务状态注入 */
export interface MasterAudition {
  url: string
  /** 提交时的草稿 BPM（成品音频固定按此速度合成） */
  bpm: number
  exit: () => void
}

interface LoopRange {
  start: number
  end: number
}

export function useTransport(
  score: Score | null | undefined,
  master?: MasterAudition | null,
): TransportState {
  const plan = useMemo(() => buildPlaybackPlan(score), [score])
  const scoreBpm = score?.bpm ?? 120
  const masterUrl = master?.url ?? null
  const totalBeats = useMemo(() => Math.max(0, scoreTotalBeats(score)), [score])
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [beat, setBeat] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [follow, setFollow] = useState(true)
  const [bpmOverride, setBpmOverride] = useState<number | null>(null)
  const [loopRange, setLoopRangeState] = useState<LoopRange | null>(null)
  const masterRef = useRef<MasterAudition | null>(master ?? null)
  masterRef.current = master ?? null

  const masterBpm = master && master.bpm > 0 ? master.bpm : scoreBpm
  const bpm = masterUrl ? masterBpm : bpmOverride ?? scoreBpm
  const source: TransportState['source'] = masterUrl ? 'master' : 'preview'
  const loopStart = useMemo(
    () => clamp(loopRange?.start ?? 0, 0, Math.max(0, totalBeats)),
    [loopRange, totalBeats],
  )
  const loopEnd = useMemo(() => {
    const raw = loopRange?.end ?? totalBeats
    return clamp(raw, loopStart, Math.max(loopStart, totalBeats))
  }, [loopRange, loopStart, totalBeats])

  const synthRef = useRef<{ dispose: () => void } | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const startRef = useRef({ time: 0, from: 0 })
  const loopRef = useRef(loop)
  loopRef.current = loop
  const planRef = useRef(plan)
  planRef.current = plan
  const totalRef = useRef(totalBeats)
  totalRef.current = totalBeats
  const bpmRef = useRef(bpm)
  bpmRef.current = bpm
  const loopStartRef = useRef(loopStart)
  loopStartRef.current = loopStart
  const loopEndRef = useRef(loopEnd)
  loopEndRef.current = loopEnd

  const clearRuntime = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    synthRef.current?.dispose()
    synthRef.current = null
    audioRef.current?.pause()
  }, [])

  /** 成品音源：按拍位换算音频时间，播放/循环/结束语义与本地预览一致 */
  const beginMaster = useCallback(
    async (fromBeat: number) => {
      const masterNow = masterRef.current
      if (!masterNow) return
      const rate = bpmRef.current > 0 ? bpmRef.current : 120
      let audio = audioRef.current
      if (!audio || audioUrlRef.current !== masterNow.url) {
        audio?.pause()
        audio = new Audio(masterNow.url)
        audio.preload = 'auto'
        audioRef.current = audio
        audioUrlRef.current = masterNow.url
      }
      const element: HTMLAudioElement = audio
      try {
        element.currentTime = (Math.max(0, fromBeat) * 60) / rate
      } catch {
        // 元数据未就绪时忽略，播放后由 tick 校正
      }
      try {
        await element.play()
      } catch (cause) {
        setPlaying(false)
        setError(cause instanceof Error ? cause.message : '成品音频播放失败')
        return
      }
      setPlaying(true)
      setError(null)
      timerRef.current = setInterval(() => {
        const current = (element.currentTime * rate) / 60
        if (loopRef.current) {
          if (current >= loopEndRef.current - 1e-6) {
            element.currentTime = (loopStartRef.current * 60) / rate
            setBeat(loopStartRef.current)
            return
          }
        } else if (element.ended || current >= totalRef.current - 1e-6) {
          clearRuntime()
          setPlaying(false)
          setBeat(totalRef.current)
          return
        }
        setBeat(current)
      }, 100)
    },
    [clearRuntime],
  )

  const begin = useCallback(
    async (fromBeat: number) => {
      clearRuntime()
      const total = totalRef.current
      const endLimit = loopRef.current ? loopEndRef.current : total
      if (total <= 0 || endLimit <= fromBeat) {
        setPlaying(false)
        if (total <= 0) setBeat(0)
        return
      }
      if (masterRef.current) {
        await beginMaster(fromBeat)
        return
      }
      const events = planRef.current.filter(
        (event) => event.beat >= fromBeat - 1e-6 && event.beat < endLimit - 1e-6,
      )
      if (events.length === 0) {
        setPlaying(false)
        return
      }
      try {
        const Tone = await import('tone')
        await Tone.start()
        // 复音合成：旋律与伴奏常在同一拍起音，单音 Synth 会因起音时刻不严格递增而抛错
        const synth = new Tone.PolySynth(Tone.Synth, {
          volume: -8,
          oscillator: { type: 'sine' },
          envelope: { attack: 0.02, decay: 0.08, sustain: 0.24, release: 0.28 },
        }).toDestination()
        synthRef.current = synth
        const rate = bpmRef.current > 0 ? bpmRef.current : 120
        events.forEach((event) => {
          const offsetSeconds = ((event.beat - fromBeat) / rate) * 60
          const durationSeconds = Math.max(0.05, (event.beats / rate) * 60)
          synth.triggerAttackRelease(
            event.frequency,
            durationSeconds,
            `+${Math.max(0, offsetSeconds).toFixed(3)}`,
          )
        })
        startRef.current = { time: performance.now(), from: fromBeat }
        setPlaying(true)
        setError(null)
        timerRef.current = setInterval(() => {
          const elapsed = (performance.now() - startRef.current.time) / 1000
          const current = startRef.current.from + (elapsed * bpmRef.current) / 60
          const end = loopRef.current ? loopEndRef.current : totalRef.current
          if (current >= end) {
            if (loopRef.current) {
              void begin(loopStartRef.current)
            } else {
              clearRuntime()
              setPlaying(false)
              setBeat(totalRef.current)
            }
            return
          }
          setBeat(current)
        }, 100)
      } catch (cause) {
        clearRuntime()
        setPlaying(false)
        setError(cause instanceof Error ? cause.message : '本地预览不可用')
      }
    },
    [beginMaster, clearRuntime],
  )

  const stop = useCallback(() => {
    clearRuntime()
    setPlaying(false)
    const target = loopRef.current ? loopStartRef.current : 0
    setBeat(target)
    const audio = audioRef.current
    if (audio) {
      try {
        audio.currentTime = (target * 60) / (bpmRef.current > 0 ? bpmRef.current : 120)
      } catch {
        // 元数据未就绪时忽略，重新播放会重设
      }
    }
  }, [clearRuntime])

  const pause = useCallback(() => {
    clearRuntime()
    setPlaying(false)
  }, [clearRuntime])

  const play = useCallback(() => {
    const total = totalRef.current
    if (total <= 0) return
    let from = beat
    if (loopRef.current) {
      if (from < loopStartRef.current - 1e-6 || from >= loopEndRef.current - 1e-6) {
        from = loopStartRef.current
      }
    } else if (from >= total - 1e-6) {
      from = 0
    }
    void begin(from)
  }, [begin, beat])

  const seek = useCallback(
    (nextBeat: number) => {
      const target = clamp(nextBeat, 0, totalBeats)
      setBeat(target)
      if (playing) {
        const insideLoop =
          !loopRef.current ||
          (target >= loopStartRef.current - 1e-6 && target < loopEndRef.current - 1e-6)
        if (insideLoop) void begin(target)
        return
      }
      const audio = audioRef.current
      if (audio) {
        try {
          audio.currentTime = (target * 60) / (bpmRef.current > 0 ? bpmRef.current : 120)
        } catch {
          // 元数据未就绪时忽略，重新播放会重设
        }
      }
    },
    [begin, playing, totalBeats],
  )

  const jumpBeats = useCallback(
    (delta: number) => {
      seek(beat + delta)
    },
    [beat, seek],
  )

  const toggleLoop = useCallback(() => setLoop((value) => !value), [])

  const setLoopRange = useCallback(
    (start: number, end: number) => {
      const total = totalRef.current
      const low = clamp(Math.min(start, end), 0, total)
      const high = clamp(Math.max(start, end), low, total)
      setLoopRangeState({ start: low, end: high })
    },
    [],
  )

  const setBpm = useCallback(
    (nextBpm: number) => {
      const value = Math.round(clamp(nextBpm, 30, 300))
      // 走带 BPM 与草稿 BPM 统一：立即生效，同时由 ComposeToolbar 写回草稿
      setBpmOverride(value === scoreBpm ? null : value)
    },
    [scoreBpm],
  )

  // 草稿 BPM 变化（命令成功 / 撤销 / 切换草稿）后清除本地覆盖，保证两处始终一致
  useEffect(() => {
    setBpmOverride(null)
  }, [scoreBpm])

  const toggleFollow = useCallback(() => setFollow((value) => !value), [])
  const exitMaster = useCallback(() => {
    masterRef.current?.exit()
  }, [])

  useEffect(
    () => () => {
      clearRuntime()
    },
    [clearRuntime],
  )

  // 成品音源切换（合成完成 / 退回本地预览 / 换草稿）时停止旧音源并回到起点
  useEffect(() => {
    clearRuntime()
    setPlaying(false)
    setBeat(0)
    setError(null)
    audioUrlRef.current = null
    audioRef.current = null
  }, [masterUrl, clearRuntime])

  useEffect(() => {
    stop()
    // 新草稿（标题变化）时回到起点；BPM 变化由 setBpm/scoreBpm 覆盖值处理
  }, [score?.title, stop])

  return {
    source,
    playing,
    loop,
    beat,
    totalBeats,
    loopStart,
    loopEnd,
    bpm,
    follow,
    error,
    play,
    pause,
    stop,
    toggleLoop,
    setLoopRange,
    seek,
    jumpBeats,
    setBpm,
    toggleFollow,
    exitMaster,
  }
}
