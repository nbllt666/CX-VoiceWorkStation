/**
 * 音高 / 拍数转换（与后端 workstation/music/score.py 的 pitch_to_midi 语义一致）。
 *
 * 支持科学音高记谱：C4 / A#3 / Bb5（大小写不敏感）。打击乐轨事件使用 GM 鼓键名，
 * 由 inventory.findDrumKey 解析为 MIDI 音号后在此转成五线谱音名。
 */
import { findDrumKey } from './inventory'

const PITCH_PATTERN = /^([A-Ga-g])([#b]?)(-?\d+)$/
const SEMITONE_BASE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

export interface ParsedPitch {
  letter: string
  accidental: '' | '#' | 'b'
  octave: number
  midi: number
}

export function parsePitch(value: string | null | undefined): ParsedPitch | null {
  if (typeof value !== 'string') return null
  const match = PITCH_PATTERN.exec(value.trim())
  if (!match) return null
  const letter = match[1].toUpperCase()
  const accidental = match[2] as '' | '#' | 'b'
  const octave = Number(match[3])
  const semitone = SEMITONE_BASE[letter]
  const offset = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0
  return { letter, accidental, octave, midi: (octave + 1) * 12 + semitone + offset }
}

export function pitchToMidi(value: string): number | null {
  return parsePitch(value)?.midi ?? null
}

export function midiToPitch(midi: number, preferFlat = false): string {
  const rounded = Math.round(midi)
  const octave = Math.floor(rounded / 12) - 1
  const name = (preferFlat ? FLAT_NAMES : SHARP_NAMES)[((rounded % 12) + 12) % 12]
  return `${name}${octave}`
}

export function pitchToFrequency(value: string): number {
  const midi = pitchToMidi(value)
  if (midi === null) return 0
  return 440 * 2 ** ((midi - 69) / 12)
}

/** VexFlow 键名：C4 → c/4，A#3 → a#/3 */
export function toVexKey(value: string): string {
  const parsed = parsePitch(value)
  if (!parsed) return 'c/4'
  return `${parsed.letter.toLowerCase()}${parsed.accidental}/${parsed.octave}`
}

/** 打击乐轨事件音名（鼓键或音名）→ 五线谱音名；无法解析时回退 C4 */
export function drumPitchToPitchName(value: string): string {
  const drum = findDrumKey(value)
  if (drum) return midiToPitch(drum.midi, true)
  if (parsePitch(value)) return value
  return 'C4'
}

/**
 * 拍数 → 时值拆解（基础时值 + 附点个数）。
 *
 * 候选集为每个基础时值 × 附点 0/1/2（值 = base × 1、base × 1.5、base × 1.75），
 * 取「不超过拍数」的最大者；因此 1.5 → `q` + 1 点、3 → `h` + 1 点、0.75 → `8` + 1 点。
 * `duration` 已带 VexFlow 的附点后缀（`qd` / `hd` / `8d`），tick 由 VexFlow 按附点倍率计算。
 */
export interface DurationSpec {
  /** VexFlow 时长串（含 `d` 附点后缀），如 `q`、`qd`、`hd` */
  duration: string
  /** 附点个数（0/1/2） */
  dots: number
}

const DURATION_BASES: Array<[number, string]> = [
  [4, 'w'],
  [2, 'h'],
  [1, 'q'],
  [0.5, '8'],
  [0.25, '16'],
  [0.125, '32'],
  [0.0625, '64'],
]

/** 附点倍率：0 点 = 1，1 点 = 1.5，2 点 = 1.75 */
const DOT_RATIO = [1, 1.5, 1.75]

export function durationSpec(beats: number): DurationSpec {
  let best: DurationSpec = { duration: '64', dots: 0 }
  let bestValue = Number.NEGATIVE_INFINITY
  DURATION_BASES.forEach(([value, base]) => {
    for (let dots = 0; dots <= 2; dots += 1) {
      const target = value * DOT_RATIO[dots]
      if (target <= beats + 1e-6 && target > bestValue) {
        bestValue = target
        best = { duration: `${base}${'d'.repeat(dots)}`, dots }
      }
    }
  })
  return best
}

/** 拍数 → VexFlow 时长（quarter=1，含附点）。非标准值取不超过它的最近标准/附点时长 */
export function durationFromBeats(beats: number): string {
  return durationSpec(beats).duration
}

/**
 * 按音级（线/间）增量移调，保留原升降号。
 *
 * 用于五线谱纵向拖动：以「原音符 y → 指针 y」的音级差换算，避免绝对 y 换算把
 * `Bb4` 之类的变化音改成自然音（也避免抓取点偏移放大音高误差）。
 */
export function transposeDiatonic(pitch: string, steps: number): string | null {
  const parsed = parsePitch(pitch)
  if (!parsed || !Number.isFinite(steps) || steps === 0) return parsed ? pitch : null
  const letterIndex = 'CDEFGAB'.indexOf(parsed.letter)
  if (letterIndex < 0) return null
  const diatonic = parsed.octave * 7 + letterIndex + Math.round(steps)
  const octave = Math.floor(diatonic / 7)
  const letter = 'CDEFGAB'[((diatonic % 7) + 7) % 7]
  return `${letter}${parsed.accidental}${octave}`
}

export function beatsToSeconds(beats: number, bpm: number): number {
  const safeBpm = bpm > 0 ? bpm : 120
  return (beats / safeBpm) * 60
}

export function secondsToBeats(seconds: number, bpm: number): number {
  const safeBpm = bpm > 0 ? bpm : 120
  return (seconds * safeBpm) / 60
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
