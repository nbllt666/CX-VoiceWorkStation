import { describe, expect, it } from 'vitest'
import type { Score } from '@/api/types'
import {
  beatAtX,
  beatsPerMeasure,
  buildScoreRows,
  compoundGroupOffsets,
  drumKeyFromY,
  findNoteIndexAtBeat,
  insertIndexForBeat,
  melodyStarts,
  pitchFromY,
  scoreTotalBeats,
  staffBeatsPerRow,
  xForBeat,
} from '@/features/compose/music/scoreLayout'
import {
  durationFromBeats,
  durationSpec,
  midiToPitch,
  parsePitch,
  pitchToFrequency,
  pitchToMidi,
  toVexKey,
  transposeDiatonic,
} from '@/features/compose/music/pitch'
import { DRUM_KEYS, INSTRUMENT_GROUPS, stylesForProgram } from '@/features/compose/music/inventory'
import {
  buildAddEventCommand,
  buildAddMelodyNoteCommands,
  buildAddTrackCommand,
  buildArrangeCommand,
  buildMelodyDragCommand,
  buildMoveNoteCommand,
  buildSetLyricCommand,
  buildSetMixCommand,
  commandErrorKey,
  commandErrorText,
  isPlaceholderMelody,
  shouldAcceptVersion,
} from '@/features/compose/music/commands'
import { buildPlaybackPlan } from '@/features/compose/music/playback'

const SCORE: Score = {
  title: '布局测试',
  bpm: 120,
  time_signature: '4/4',
  key: 'C',
  melody: [
    { pitch: 'C4', beats: 1, lyric: '星' },
    { pitch: 'E4', beats: 1, lyric: '夜' },
    { pitch: 'G4', beats: 2, lyric: '' },
    { pitch: 'C5', beats: 4, lyric: '' },
  ],
  chords: [
    { chord: 'C', beats: 4 },
    { chord: 'Am', beats: 4 },
  ],
  accompaniment_tracks: [
    {
      id: 'trk_piano',
      name: '钢琴',
      program: 0,
      mode: 'auto',
      style: 'block_chords',
      volume: 100,
      pan: 64,
      events: [],
    },
    {
      id: 'trk_drum',
      name: '鼓组',
      program: -1,
      mode: 'auto',
      style: 'rock_4beat',
      volume: 92,
      pan: 64,
      events: [{ pitch: 'kick', beats: 1, offset: 1 }],
    },
  ],
}

describe('音高与时长转换', () => {
  it('解析科学音高并转 MIDI（含升降号）', () => {
    expect(parsePitch('C4')?.midi).toBe(60)
    expect(parsePitch('A#3')?.midi).toBe(58)
    expect(parsePitch('Bb5')?.midi).toBe(82)
    expect(parsePitch('H4')).toBeNull()
    expect(pitchToMidi('C5')).toBe(72)
    expect(midiToPitch(60)).toBe('C4')
    expect(midiToPitch(58, true)).toBe('Bb3')
    expect(toVexKey('A#3')).toBe('a#/3')
    expect(pitchToFrequency('A4')).toBeCloseTo(440)
  })

  it('拍数映射到 VexFlow 时长（附点用 d 后缀，tick 自动按附点倍率）', () => {
    expect(durationFromBeats(4)).toBe('w')
    expect(durationFromBeats(2)).toBe('h')
    expect(durationFromBeats(1)).toBe('q')
    expect(durationFromBeats(0.5)).toBe('8')
    expect(durationFromBeats(0.25)).toBe('16')
    // 附点时值：3 = 附点二分、1.5 = 附点四分、0.75 = 附点八分（旧行为全部退化为基础时值）
    expect(durationFromBeats(3)).toBe('hd')
    expect(durationFromBeats(1.5)).toBe('qd')
    expect(durationFromBeats(0.75)).toBe('8d')
    expect(durationSpec(3)).toEqual({ duration: 'hd', dots: 1 })
    expect(durationSpec(1)).toEqual({ duration: 'q', dots: 0 })
    expect(durationFromBeats(0.1)).toBe('64d')
  })

  it('按音级增量移调保留升降号（五线谱纵向拖动用）', () => {
    expect(transposeDiatonic('E4', -4)).toBe('A3')
    expect(transposeDiatonic('Ab4', -3)).toBe('Eb4')
    expect(transposeDiatonic('C#4', 7)).toBe('C#5')
    expect(transposeDiatonic('Bb4', 0)).toBe('Bb4')
    expect(transposeDiatonic('X4', 1)).toBeNull()
  })
})

describe('音乐库存镜像', () => {
  it('GM 16 组共 128 音色，program 连续', () => {
    expect(INSTRUMENT_GROUPS).toHaveLength(16)
    const total = INSTRUMENT_GROUPS.reduce((sum, group) => sum + group.instruments.length, 0)
    expect(total).toBe(128)
    const last = INSTRUMENT_GROUPS[15].instruments[7]
    expect(last.program).toBe(127)
  })

  it('节奏型按轨类型过滤，鼓键共 10 个', () => {
    expect(stylesForProgram(0).map((style) => style.id)).toEqual([
      'block_chords',
      'arpeggio',
      'root_eighth',
    ])
    expect(stylesForProgram(-1).map((style) => style.id)).toEqual(['rock_4beat'])
    expect(DRUM_KEYS).toHaveLength(10)
  })
})

describe('谱面行布局与命中', () => {
  it('拍号换算为四分音符拍数（分母参与，6/8 = 3 拍）', () => {
    expect(beatsPerMeasure('4/4')).toBe(4)
    expect(beatsPerMeasure('3/4')).toBe(3)
    expect(beatsPerMeasure('2/4')).toBe(2)
    expect(beatsPerMeasure('6/8')).toBe(3)
    expect(beatsPerMeasure('2/2')).toBe(4)
    expect(beatsPerMeasure('12/8')).toBe(6)
    // 非法/缺失回退 4/4；异常拍号被夹在 [1, 16]
    expect(beatsPerMeasure(undefined)).toBe(4)
    expect(beatsPerMeasure('abc')).toBe(4)
    expect(beatsPerMeasure('0/4')).toBe(4)
    expect(beatsPerMeasure('32/1')).toBe(16)
  })

  it('行宽按整小节对齐：4/4 保持 16，3/4 与 6/8 取整数个小节', () => {
    expect(staffBeatsPerRow('4/4')).toBe(16)
    expect(staffBeatsPerRow(undefined)).toBe(16)
    expect(staffBeatsPerRow('3/4')).toBe(15)
    expect(staffBeatsPerRow('6/8')).toBe(15)
    expect(staffBeatsPerRow('2/4')).toBe(16)
    expect(staffBeatsPerRow('12/8')).toBe(18)
  })

  it('复拍子分组边界：每 3 个八分音符一组（1.5 拍）', () => {
    expect(compoundGroupOffsets('6/8')).toEqual([1.5])
    expect(compoundGroupOffsets('9/8')).toEqual([1.5, 3])
    expect(compoundGroupOffsets('12/8')).toEqual([1.5, 3, 4.5])
    expect(compoundGroupOffsets('4/4')).toEqual([])
    expect(compoundGroupOffsets('3/8')).toEqual([])
    expect(compoundGroupOffsets('3/4')).toEqual([])
  })

  it('极小拍号不被下限抬升（1/8 = 0.5 拍、3/16 = 0.75 拍）', () => {
    expect(beatsPerMeasure('1/8')).toBe(0.5)
    expect(beatsPerMeasure('3/16')).toBe(0.75)
    expect(beatsPerMeasure('0/4')).toBe(4)
  })

  it('跨行长音符按行切分：末段标续出、下一起始段标续入', () => {
    const crossRow: Score = {
      ...SCORE,
      melody: [
        { pitch: 'C4', beats: 4, lyric: '一' },
        { pitch: 'D4', beats: 6, lyric: '二' },
        { pitch: 'E4', beats: 6, lyric: '三' },
      ],
      chords: [],
      accompaniment_tracks: [],
    }
    const rows = buildScoreRows(crossRow, 8)
    // 第 0 行：C4 全在行内；D4 从第 4 拍起只露前 4 拍
    expect(rows[0].melody.map((note) => note.index)).toEqual([0, 1])
    const first = rows[0].melody[0]
    expect(first).toMatchObject({ beats: 4, continuesFromPrev: false, continuesNext: false })
    const tail = rows[0].melody[1]
    expect(tail).toMatchObject({ start: 4, beats: 4, continuesFromPrev: false, continuesNext: true })
    // 第 1 行：D4 续段从行首起 2 拍，E4 从第 10 拍起 6 拍
    expect(rows[1].melody.map((note) => note.index)).toEqual([1, 2])
    const head = rows[1].melody[0]
    expect(head).toMatchObject({ start: 8, beats: 2, continuesFromPrev: true, continuesNext: false, lyric: '' })
    expect(rows[1].melody[1]).toMatchObject({ start: 10, beats: 6, continuesFromPrev: false })
    // 整谱音符下标不丢失
    expect(scoreTotalBeats(crossRow)).toBe(16)
  })

  it('伴奏轨跨行事件同样按行切分（不溢出、下行有续段）', () => {
    const crossTrack: Score = {
      ...SCORE,
      melody: [],
      chords: [],
      accompaniment_tracks: [
        {
          id: 'trk_piano',
          name: '钢琴',
          program: 0,
          mode: 'manual',
          events: [
            { pitch: 'C3', beats: 4, offset: 0 },
            { pitch: 'G3', beats: 6, offset: 4 },
          ],
        },
      ],
    }
    const rows = buildScoreRows(crossTrack, 8)
    expect(rows[0].tracks[0].events.map((event) => event.index)).toEqual([0, 1])
    expect(rows[0].tracks[0].events[1]).toMatchObject({
      index: 1,
      offset: 4,
      beats: 4,
      continuesFromPrev: false,
      continuesNext: true,
    })
    expect(rows[1].tracks[0].events[0]).toMatchObject({
      index: 1,
      offset: 8,
      beats: 2,
      continuesFromPrev: true,
      continuesNext: false,
    })
  })

  it('按 beatsPerRow 分段，音符落在起始行', () => {
    const rows = buildScoreRows(SCORE, 4)
    expect(rows).toHaveLength(2)
    expect(rows[0].melody.map((note) => note.index)).toEqual([0, 1, 2])
    expect(rows[0].chords.map((chord) => chord.chord)).toEqual(['C'])
    expect(rows[1].melody.map((note) => note.index)).toEqual([3])
    expect(rows[1].chords.map((chord) => chord.chord)).toEqual(['Am'])
    expect(scoreTotalBeats(SCORE)).toBe(8)
  })

  it('点击 x 映射为 0.25 拍吸附的拍位', () => {
    const rows = buildScoreRows(SCORE, 8)
    const row = rows[0]
    const beat = beatAtX(200, 44, 816, row)
    expect(beat).toBe(1.5)
    expect(xForBeat(4, 44, 816, row)).toBeCloseTo(44 + (4 / 8) * 816)
    expect(xForBeat(999, 44, 816, row)).toBeCloseTo(860)
  })

  it('音符命中/插入序号/打击乐 y 映射', () => {
    const starts = melodyStarts(SCORE.melody)
    expect(findNoteIndexAtBeat(starts, 1)).toBe(1)
    expect(findNoteIndexAtBeat(starts, 1.6)).toBeNull()
    expect(insertIndexForBeat(starts, 1.1)).toBe(2)
    expect(insertIndexForBeat(starts, 99)).toBe(4)
    expect(pitchFromY(0, 0, 36, 48, 84)).toBe('C6')
    expect(pitchFromY(36, 0, 36, 48, 84)).toBe('C3')
    expect(drumKeyFromY(0, 0, 100)).toBe(DRUM_KEYS[0].key)
    expect(drumKeyFromY(100, 0, 100)).toBe(DRUM_KEYS[9].key)
  })
})

describe('交互 → 命令映射', () => {
  it('旋律中间插入 = add_note + move_note 到目标序号', () => {
    const calls = buildAddMelodyNoteCommands(SCORE.melody, 1, 'D4', 1, '新')
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({
      command: 'add_note',
      args: { track: 'melody', pitch: 'D4', beats: 1, lyric: '新' },
    })
    expect(calls[1]).toMatchObject({
      command: 'move_note',
      args: { track: 'melody', note_id: 4, new_offset: 1 },
    })
  })

  it('空白草稿占位首个音符只发 add_note', () => {
    const calls = buildAddMelodyNoteCommands(
      [{ pitch: 'C4', beats: 4, lyric: '' }],
      0,
      'E4',
      1,
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].args).toMatchObject({ track: 'melody', pitch: 'E4' })
  })

  it('占位旋律判定：仅「单个 C4 全音符且无歌词」算占位', () => {
    expect(isPlaceholderMelody([{ pitch: 'C4', beats: 4, lyric: '' }])).toBe(true)
    expect(isPlaceholderMelody([{ pitch: 'C4', beats: 4, lyric: '词' }])).toBe(false)
    expect(isPlaceholderMelody([{ pitch: 'D4', beats: 4, lyric: '' }])).toBe(false)
    expect(
      isPlaceholderMelody([
        { pitch: 'C4', beats: 4, lyric: '' },
        { pitch: 'E4', beats: 1, lyric: '' },
      ]),
    ).toBe(false)
  })

  it('伴奏轨点击按 offset 插入；拖拽按落点移动并可改音高', () => {
    expect(buildAddEventCommand('trk_piano', 'C3', 1, 4)).toEqual({
      command: 'add_note',
      args: { track: 'trk_piano', pitch: 'C3', beats: 1, offset: 4, lyric: '' },
    })
    expect(buildMoveNoteCommand('trk_piano', 0, 6, 'E3')).toEqual({
      command: 'move_note',
      args: { track: 'trk_piano', note_id: 0, new_offset: 6, new_pitch: 'E3' },
    })
    const melodyDrag = buildMelodyDragCommand(SCORE.melody, 0, 3.5, 'G3')
    expect(melodyDrag.args).toMatchObject({ track: 'melody', note_id: 0, new_offset: 2, new_pitch: 'G3' })
  })

  it('轨道/和弦/歌词/混音命令形状符合契约', () => {
    expect(buildAddTrackCommand({ name: '弦乐', program: 48, mode: 'auto', style: 'arpeggio' })).toEqual({
      command: 'add_track',
      args: { name: '弦乐', program: 48, mode: 'auto', style: 'arpeggio' },
    })
    expect(buildArrangeCommand('trk_1')).toEqual({
      command: 'arrange_track',
      args: { track_id: 'trk_1' },
    })
    expect(buildSetLyricCommand(2, '唱')).toEqual({
      command: 'set_lyric',
      args: { note_id: 2, lyric: '唱' },
    })
    expect(buildSetMixCommand('trk_1', { volume: 90, pan: 70 })).toEqual({
      command: 'set_track_mix',
      args: { track_id: 'trk_1', volume: 90, pan: 70 },
    })
  })

  it('10 个错误码都有独立文案，未知码回退 UNKNOWN', () => {
    const t = (key: string) => key
    expect(commandErrorKey('TRACK_MODE_INVALID')).toBe('compose.error.TRACK_MODE_INVALID')
    expect(commandErrorKey('NOPE')).toBe('compose.error.UNKNOWN')
    expect(commandErrorText(t, 'NOTE_NOT_FOUND', '音符不存在')).toContain('compose.error.NOTE_NOT_FOUND')
  })

  it('version 守卫：落后响应不接受，等值/更高接受', () => {
    expect(shouldAcceptVersion(5, 4)).toBe(false)
    expect(shouldAcceptVersion(5, 5)).toBe(true)
    expect(shouldAcceptVersion(5, 6)).toBe(true)
    expect(shouldAcceptVersion(5, undefined)).toBe(true)
  })
})

describe('本地预览播放计划', () => {
  it('旋律与伴奏事件按拍位排序并计算频率', () => {
    const plan = buildPlaybackPlan(SCORE)
    expect(plan.map((event) => event.beat)).toEqual([0, 1, 1, 2, 4])
    expect(plan[0]).toMatchObject({ pitch: 'C4', source: 'melody' })
    expect(plan.find((event) => event.source === 'accompaniment')?.frequency).toBeGreaterThan(0)
  })

  it('同一拍可同时包含旋律与伴奏事件（复音调度前提）', () => {
    const plan = buildPlaybackPlan({
      title: '同拍',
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
    })
    expect(plan).toHaveLength(2)
    expect(plan.filter((event) => event.beat === 0)).toHaveLength(2)
  })
})
