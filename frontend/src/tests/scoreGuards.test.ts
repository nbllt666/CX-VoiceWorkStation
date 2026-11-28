import { describe, expect, it } from 'vitest'
import type { Score } from '@/api/types'
import { isLastMelodyNote } from '@/features/compose/music/scoreGuards'

function scoreWith(melodySize: number): Score {
  return {
    title: '守卫',
    bpm: 120,
    melody: Array.from({ length: melodySize }, () => ({ pitch: 'C4', beats: 1, lyric: '' })),
  }
}

describe('isLastMelodyNote', () => {
  it('主旋律仅剩一个音符时禁止删除', () => {
    expect(isLastMelodyNote(scoreWith(1), 'melody', 0)).toBe(true)
  })

  it('主旋律有多个音符时允许删除', () => {
    expect(isLastMelodyNote(scoreWith(2), 'melody', 0)).toBe(false)
    expect(isLastMelodyNote(scoreWith(2), 'melody', 1)).toBe(false)
  })

  it('伴奏轨事件不受该约束', () => {
    expect(isLastMelodyNote(scoreWith(1), 'trk_0', 0)).toBe(false)
  })

  it('未选音符或无草稿时不拦截', () => {
    expect(isLastMelodyNote(scoreWith(1), 'melody', null)).toBe(false)
    expect(isLastMelodyNote(null, 'melody', 0)).toBe(false)
  })
})
