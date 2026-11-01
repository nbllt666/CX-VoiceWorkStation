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
  error: string | null
  play: () => void
  stop: () => void
  toggleLoop: () => void
  seek: (beat: number) => void
  jumpBeats: (delta: number) => void
}

export function useTransport(score: Score | null | undefined): TransportState {
  const plan = useMemo(() => buildPlaybackPlan(score), [score])
  const bpm = score?.bpm ?? 120
  const totalBeats = useMemo(() => Math.max(0, scoreTotalBeats(score)), [score])
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [beat, setBeat] = useState(0)
  const [error, setError] = useState<string | null>(null)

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
      const events = planRef.current.filter((event) => event.beat >= fromBeat - 1e-6)
      const total = totalRef.current
      if (events.length === 0 || total <= 0) {
        setPlaying(false)
        setBeat(0)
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
        timerRef.current = setInterval(() => {
          const elapsed = (performance.now() - startRef.current.time) / 1000
          const current = startRef.current.from + (elapsed * bpmRef.current) / 60
          if (current >= totalRef.current) {
            if (loopRef.current) {
              void begin(0)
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
    setBeat(0)
  }, [clearRuntime])

  const play = useCallback(() => {
    const from = playing ? beat : beat >= totalBeats ? 0 : beat
    void begin(from)
  }, [begin, beat, playing, totalBeats])

  const seek = useCallback(
    (nextBeat: number) => {
      const target = clamp(nextBeat, 0, totalBeats)
      setBeat(target)
      if (playing) void begin(target)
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

  useEffect(
    () => () => {
      clearRuntime()
    },
    [clearRuntime],
  )

  useEffect(() => {
    stop()
  }, [score?.title, score?.bpm, stop])

  return {
    playing,
    loop,
    beat,
    totalBeats,
    error,
    play,
    stop,
    toggleLoop,
    seek,
    jumpBeats,
  }
}
