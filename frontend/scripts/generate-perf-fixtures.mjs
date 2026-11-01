/**
 * 生成 R22 性能预算固定 fixture（确定性、无随机源）。
 *
 * 产物（frontend/src/tests/fixtures/）：
 *  - score_500_8.json   : 500 个音符事件 / 8 轨（1 旋律 + 7 伴奏）
 *  - score_2000_16.json : 2000 个音符事件 / 16 轨（1 旋律 + 15 伴奏）
 *
 * 用法：node scripts/generate-perf-fixtures.mjs
 * 重新生成后 fixture 内容应逐字节一致（无随机、无时间戳）。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = resolve(HERE, '../src/tests/fixtures')

const SCALE_PITCHES = ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5']
const LYRIC_CHARS = ['星', '夜', '风', '雨', '梦', '海', '光', '路']
const DRUM_PATTERN = ['kick', 'snare', 'closed_hihat', 'snare']

/** 按拍位累积定位的主旋律（无 offset，与 score v2 旋律轨语义一致）。 */
function buildMelody(count, noteBeats) {
  return Array.from({ length: count }, (_, index) => ({
    pitch: SCALE_PITCHES[index % SCALE_PITCHES.length],
    beats: noteBeats,
    lyric: index % 4 === 0 ? LYRIC_CHARS[index % LYRIC_CHARS.length] : '',
  }))
}

/** 和弦骨架：每 4 拍一个和弦，覆盖 melody 总拍数。 */
function buildChords(totalBeats, chordBeats = 4) {
  const progression = ['C', 'Am', 'F', 'G']
  const count = Math.max(1, Math.ceil(totalBeats / chordBeats))
  return Array.from({ length: count }, (_, index) => ({
    chord: progression[index % progression.length],
    beats: chordBeats,
  }))
}

/**
 * 伴奏轨事件：显式 offset 均匀铺开，避免与行边界恰好相等（浮点比较用近似）。
 * 事件数分布由 counts 给出；最后一个 offset 保证 < totalBeats。
 */
function buildTrackEvents(track, count, totalBeats) {
  const spacing = totalBeats / count
  const pitches =
    track.program === -1
      ? DRUM_PATTERN
      : ['C3', 'E3', 'G3', 'B3', 'D4', 'F4', 'A4', 'C5']

  return Array.from({ length: count }, (_, index) => {
    const raw = index * spacing
    const offset = Math.min(totalBeats - 0.5, Math.round(raw * 4) / 4)
    return {
      pitch:
        track.program === -1
          ? pitches[index % pitches.length]
          : pitches[(index + track.seed) % pitches.length],
      beats: 0.5,
      offset,
      velocity: 64 + ((index + track.seed) % 4) * 8,
    }
  })
}

function buildScore({ title, melodyCount, trackCount, accompanimentEvents }) {
  const melody = buildMelody(melodyCount, 0.5)
  const melodyBeats = melody.reduce((sum, note) => sum + note.beats, 0)
  const chords = buildChords(melodyBeats)

  const trackSpecs = [
    { id: 'trk_piano', name: '钢琴', program: 0, mode: 'auto', style: 'block_chords' },
    { id: 'trk_guitar', name: '吉他', program: 24, mode: 'auto', style: 'arpeggio' },
    { id: 'trk_bass', name: '贝斯', program: 33, mode: 'manual' },
    { id: 'trk_strings', name: '弦乐', program: 48, mode: 'auto', style: 'block_chords' },
    { id: 'trk_flute', name: '长笛', program: 73, mode: 'manual' },
    { id: 'trk_synth', name: '合成器', program: 80, mode: 'manual' },
    { id: 'trk_drums', name: '鼓组', program: -1, mode: 'auto', style: 'rock_4beat' },
    { id: 'trk_organ', name: '风琴', program: 19, mode: 'manual' },
    { id: 'trk_trumpet', name: '小号', program: 56, mode: 'manual' },
    { id: 'trk_sax', name: '萨克斯', program: 65, mode: 'manual' },
    { id: 'trk_choir', name: '合唱', program: 52, mode: 'manual' },
    { id: 'trk_pad', name: '铺底', program: 89, mode: 'manual' },
    { id: 'trk_lead', name: '主音', program: 81, mode: 'manual' },
    { id: 'trk_cello', name: '大提琴', program: 42, mode: 'manual' },
    { id: 'trk_bell', name: '钟琴', program: 14, mode: 'manual' },
  ]

  const accompaniment_tracks = Array.from({ length: trackCount - 1 }, (_, index) => {
    const spec = trackSpecs[index]
    const count = accompanimentEvents[index]
    return {
      ...spec,
      volume: 100,
      pan: 64,
      events: buildTrackEvents({ ...spec, seed: index }, count, melodyBeats),
    }
  })

  return {
    title,
    bpm: 120,
    time_signature: '4/4',
    key: 'C',
    melody,
    chords,
    accompaniment_tracks,
  }
}

/** 把 total 平均分到 n 份（前 remainder 份多 1），确定性。 */
function distribute(total, n) {
  const base = Math.floor(total / n)
  const remainder = total % n
  return Array.from({ length: n }, (_, index) => base + (index < remainder ? 1 : 0))
}

const fixtures = [
    {
      fileName: 'score_500_8.json',
      score: buildScore({
        title: '性能基线 500 音符 / 8 轨',
        melodyCount: 250,
        trackCount: 8,
        accompanimentEvents: distribute(250, 7),
      }),
    },
    {
      fileName: 'score_2000_16.json',
      score: buildScore({
        title: '性能基线 2000 音符 / 16 轨',
        melodyCount: 1000,
        trackCount: 16,
        accompanimentEvents: distribute(1000, 15),
      }),
    },
  ]

mkdirSync(OUT_DIR, { recursive: true })
for (const { fileName, score } of fixtures) {
  const path = resolve(OUT_DIR, fileName)
  writeFileSync(path, `${JSON.stringify(score, null, 2)}\n`, 'utf8')
  const events = score.melody.length +
    score.accompaniment_tracks.reduce((sum, track) => sum + track.events.length, 0)
  const size = Buffer.byteLength(JSON.stringify(score, null, 2))
  console.log(
    `[INFO] ${fileName} — tracks=${score.accompaniment_tracks.length + 1} notes=${events} bytes=${size}`,
  )
}
