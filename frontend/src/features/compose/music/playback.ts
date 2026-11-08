/**
 * 本地预览走带（Tone.js 动态加载，避免测试环境在 import 期创建 AudioContext）。
 *
 * 明确定位：本地预览音非服务端合成真值；成品播放走任务/歌曲的 audio_url。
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
  playing: boolean
  loop: boolean
  beat: number
  totalBeats: number
  loopStart: number
  loopEnd: number
  /** 实际生效的本地预览 BPM（含工具栏覆盖值） */
  bpm: number
  /** 播放中提交、等待停止后生效的 BPM */
  pendingBpm: number | null
  follow: boolean
  error: string | null
  notice: string | null
  play: () => void
  pause: () => void
  stop: () => void
  toggleLoop: () => void
  setLoopRange: (start: number, end: number) => void
  seek: (beat: number) => void
  jumpBeats: (delta: number) => void
  setBpm: (bpm: number) => void
  toggleFollow: () => void
  clearNotice: () => void
}

interface LoopRange {
  start: number
  end: number
}

export function useTransport(score: Score | null | undefined): TransportState {
  const plan = useMemo(() => buildPlaybackPlan(score), [score])
  const scoreBpm = score?.bpm ?? 120
  const totalBeats = useMemo(() => Math.max(0, scoreTotalBeats(score)), [score])
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [beat, setBeat] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [follow, setFollow] = useState(true)
  const [bpmOverride, setBpmOverride] = useState<number | null>(null)
  const [pendingBpm, setPendingBpm] = useState<number | null>(null)
  const [loopRange, setLoopRangeState] = useState<LoopRange | null>(null)
  const pendingBpmRef = useRef<number | null>(null)
  pendingBpmRef.current = pendingBpm

  const bpm = bpmOverride ?? scoreBpm
  const loopStart = useMemo(
    () => clamp(loopRange?.start ?? 0, 0, Math.max(0, totalBeats)),
    [loopRange, totalBeats],
  )
  const loopEnd = useMemo(() => {
    const raw = loopRange?.end ?? totalBeats
    return clamp(raw, loopStart, Math.max(loopStart, totalBeats))
  }, [loopRange, loopStart, totalBeats])

  const synthRef = useRef<{ dispose: () => void } | null>(null)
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
  }, [])

  const begin = useCallback(
    async (fromBeat: number) => {
      clearRuntime()
      const total = totalRef.current
      const endLimit = loopRef.current ? loopEndRef.current : total
      const events = planRef.current.filter(
        (event) => event.beat >= fromBeat - 1e-6 && event.beat < endLimit - 1e-6,
      )
      if (events.length === 0 || total <= 0 || endLimit <= fromBeat) {
        setPlaying(false)
        if (total <= 0) setBeat(0)
        return
      }
      try {
        const Tone = await import('tone')
        await Tone.start()
        const synth = new Tone.Synth({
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
        setNotice(null)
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
    [clearRuntime],
  )

  const stop = useCallback(() => {
    clearRuntime()
    setPlaying(false)
    const target = loopRef.current ? loopStartRef.current : 0
    setBeat(target)
    if (pendingBpmRef.current !== null) {
      setBpmOverride(pendingBpmRef.current)
      setPendingBpm(null)
    }
    setNotice(null)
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
      if (playing) {
        setPendingBpm(value)
        setNotice('BPM 已记录，停止后生效')
        return
      }
      setPendingBpm(null)
      setNotice(null)
      setBpmOverride(value === scoreBpm ? null : value)
    },
    [playing, scoreBpm],
  )

  const toggleFollow = useCallback(() => setFollow((value) => !value), [])
  const clearNotice = useCallback(() => setNotice(null), [])

  useEffect(
    () => () => {
      clearRuntime()
    },
    [clearRuntime],
  )

  useEffect(() => {
    stop()
    // 新草稿（标题变化）时回到起点；BPM 变化由 setBpm/scoreBpm 覆盖值处理
  }, [score?.title, stop])

  return {
    playing,
    loop,
    beat,
    totalBeats,
    loopStart,
    loopEnd,
    bpm,
    pendingBpm,
    follow,
    error,
    notice,
    play,
    pause,
    stop,
    toggleLoop,
    setLoopRange,
    seek,
    jumpBeats,
    setBpm,
    toggleFollow,
    clearNotice,
  }
}
