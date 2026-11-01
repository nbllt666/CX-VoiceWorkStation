/**
 * R22 前端性能预算单测（纯函数口径）。
 *
 * 度量对象：scoreLayout 行级分段（buildScoreRows）、旋律起拍定位（melodyStarts）、
 * 交互→命令映射（buildMelodyDragCommand / buildAddMelodyNoteCommands）。
 * 预算（spec R22 / T14）：500 音符 8 轨布局 ≤50ms；2000 音符 16 轨布局 ≤150ms。
 * 未达标直接断言失败，禁止改口径；实测值同时落盘为证据 JSON。
 */
import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import type { Score } from '@/api/types'
import { buildScoreRows, melodyStarts, scoreTotalBeats } from '@/features/compose/music/scoreLayout'
import { buildAddMelodyNoteCommands, buildMelodyDragCommand } from '@/features/compose/music/commands'
import score5008 from './fixtures/score_500_8.json'
import score200016 from './fixtures/score_2000_16.json'

const SCORE_500_8 = score5008 as unknown as Score
const SCORE_2000_16 = score200016 as unknown as Score

const LAYOUT_BUDGET_500_8_MS = 50
const LAYOUT_BUDGET_2000_16_MS = 150

// vitest cwd = frontend/（也兼容从仓库根直接调用 vitest）；证据目录固定到仓库 .trae/documents/test_reports/
const PROJECT_ROOT = basename(process.cwd()) === 'frontend' ? resolve(process.cwd(), '..') : process.cwd()
const REPORT_DIR_NAME = `perf_${formatDate(new Date())}`

interface Measurement {
  /** 指标名 */
  name: string
  /** 单位（ms / fps / count / MB） */
  unit: string
  /** 采样次数（median 口径时为有效采样数） */
  samples: number
  /** 中位数 */
  median: number
  /** 最小值 */
  min: number
  /** 最大值 */
  max: number
  /** 预算（无预算则为 null，仅记录） */
  budget: number | null
  /** 是否达标；无预算时为 null */
  pass: boolean | null
  /** 补充说明 */
  note?: string
}

function formatDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** 计时：先跑 warmupRuns 次丢弃，再采样 runs 次，返回统计量。 */
function timeIt(fn: () => void, runs = 9, warmupRuns = 2): { samples: number[]; median: number; min: number; max: number } {
  for (let index = 0; index < warmupRuns; index += 1) fn()
  const samples: number[] = []
  for (let index = 0; index < runs; index += 1) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  return {
    samples,
    median: round(median(samples)),
    min: round(Math.min(...samples)),
    max: round(Math.max(...samples)),
  }
}

function makeMeasurement(
  name: string,
  timing: ReturnType<typeof timeIt>,
  budget: number | null,
  note?: string,
): Measurement {
  return {
    name,
    unit: 'ms',
    samples: timing.samples.length,
    median: timing.median,
    min: timing.min,
    max: timing.max,
    budget,
    pass: budget === null ? null : timing.median <= budget,
    ...(note ? { note } : {}),
  }
}

/** 事件总数 = 旋律音符 + 全部伴奏轨事件。 */
function noteEventCount(score: Score): number {
  return (
    score.melody.length +
    (score.accompaniment_tracks ?? []).reduce((sum, track) => sum + (track.events ?? []).length, 0)
  )
}

describe('R22 fixture 完整性', () => {
  it('500 音符 / 8 轨 fixture 合法且计数精确', () => {
    expect(SCORE_500_8.title.length).toBeGreaterThan(0)
    expect(SCORE_500_8.bpm).toBeGreaterThan(0)
    expect((SCORE_500_8.accompaniment_tracks ?? []).length + 1).toBe(8)
    expect(noteEventCount(SCORE_500_8)).toBe(500)
    expect(SCORE_500_8.melody.some((note) => note.lyric)).toBe(true)
    expect((SCORE_500_8.chords ?? []).length).toBeGreaterThan(0)
    expect((SCORE_500_8.accompaniment_tracks ?? []).some((track) => track.program === -1)).toBe(true)
  })

  it('2000 音符 / 16 轨 fixture 合法且计数精确', () => {
    expect(SCORE_2000_16.title.length).toBeGreaterThan(0)
    expect(SCORE_2000_16.bpm).toBeGreaterThan(0)
    expect((SCORE_2000_16.accompaniment_tracks ?? []).length + 1).toBe(16)
    expect(noteEventCount(SCORE_2000_16)).toBe(2000)
    expect(SCORE_2000_16.melody.some((note) => note.lyric)).toBe(true)
    expect((SCORE_2000_16.chords ?? []).length).toBeGreaterThan(0)
  })
})

describe('R22 前端布局预算（纯函数）', () => {
  const measurements: Measurement[] = []

  it(`500 音符 / 8 轨行级分段中位数 ≤ ${LAYOUT_BUDGET_500_8_MS}ms`, () => {
    const timing = timeIt(() => {
      buildScoreRows(SCORE_500_8, 16)
    })
    const rowCount = buildScoreRows(SCORE_500_8, 16).length
    const measurement = makeMeasurement(
      'layout_500_8_buildScoreRows',
      timing,
      LAYOUT_BUDGET_500_8_MS,
      `行数=${rowCount}，总拍=${scoreTotalBeats(SCORE_500_8)}`,
    )
    measurements.push(measurement)
    expect(measurement.pass).toBe(true)
  })

  it(`2000 音符 / 16 轨行级分段中位数 ≤ ${LAYOUT_BUDGET_2000_16_MS}ms`, () => {
    const timing = timeIt(() => {
      buildScoreRows(SCORE_2000_16, 16)
    })
    const rowCount = buildScoreRows(SCORE_2000_16, 16).length
    const measurement = makeMeasurement(
      'layout_2000_16_buildScoreRows',
      timing,
      LAYOUT_BUDGET_2000_16_MS,
      `行数=${rowCount}，总拍=${scoreTotalBeats(SCORE_2000_16)}`,
    )
    measurements.push(measurement)
    expect(measurement.pass).toBe(true)
  })

  it('旋律起拍定位与命令映射开销可忽略（记录值）', () => {
    const starts = melodyStarts(SCORE_2000_16.melody)
    const startsTiming = timeIt(() => {
      melodyStarts(SCORE_2000_16.melody)
    })
    measurements.push(
      makeMeasurement('melodyStarts_2000', startsTiming, null, `起拍数=${starts.length}`),
    )

    const dragTiming = timeIt(() => {
      buildMelodyDragCommand(SCORE_2000_16.melody, 499, 250.5, 'E4')
    })
    measurements.push(makeMeasurement('buildMelodyDragCommand_2000', dragTiming, 10))

    const addTiming = timeIt(() => {
      buildAddMelodyNoteCommands(SCORE_2000_16.melody, 500, 'G4', 1, '词')
    })
    measurements.push(makeMeasurement('buildAddMelodyNoteCommands_2000', addTiming, 10))

    // 仅记录，断言放在预算用例中；这里保证指标确实产生
    expect(measurements.length).toBeGreaterThanOrEqual(5)
  })

  it('落盘证据 JSON（不伪造：null 表示无预算项）', () => {
    const targetDir = resolve(PROJECT_ROOT, '.trae', 'documents', 'test_reports', REPORT_DIR_NAME)
    mkdirSync(targetDir, { recursive: true })
    const evidencePath = resolve(targetDir, 'frontend_bench.json')
    const payload = {
      task: 'T14 性能预算与优化证据',
      requirement: 'R22',
      generated_at: new Date().toISOString(),
      runtime: {
        node: process.version,
        vitest: true,
        environment: 'jsdom',
        measurement: 'performance.now() 中位数（warmup 2 次后采样 9 次）',
      },
      fixtures: {
        score_500_8: { tracks: 8, note_events: noteEventCount(SCORE_500_8), total_beats: scoreTotalBeats(SCORE_500_8) },
        score_2000_16: { tracks: 16, note_events: noteEventCount(SCORE_2000_16), total_beats: scoreTotalBeats(SCORE_2000_16) },
      },
      measurements,
      all_budgeted_pass: measurements.filter((item) => item.budget !== null).every((item) => item.pass === true),
    }
    writeFileSync(evidencePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    const dirName = dirname(evidencePath)
    expect(dirName).toContain('perf_')
    expect(measurements.filter((item) => item.budget !== null).length).toBe(4)
    expect(payload.all_budgeted_pass).toBe(true)
  })
})
