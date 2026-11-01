/**
 * 性能测试台（仅测试用，不参与业务路由与生产构建）。
 *
 * 用途：在真实浏览器（Playwright Chromium）中用固定 fixture 渲染 StaffScore，
 * 测量首屏可交互、行级布局耗时、滚动 fps、拖拽 fps 与 JS 堆占用。
 * 访问：/perf-harness.html?fixture=500x8 或 ?fixture=2000x16
 */
import { createRoot } from 'react-dom/client'
import '@/styles/tokens.css'
import '@/styles/global.css'
import type { Score } from '@/api/types'
import { StaffScore } from '@/features/compose/StaffScore'
import { buildScoreRows } from '@/features/compose/music/scoreLayout'
import score5008 from '../fixtures/score_500_8.json'
import score200016 from '../fixtures/score_2000_16.json'

interface FrameProbeResult {
  /** 实测 fps（frames / durationSeconds） */
  fps: number
  /** 采样帧数 */
  frames: number
  /** 采样时长（ms） */
  durationMs: number
  /** 最大单帧间隔（ms） */
  maxFrameMs: number
}

interface PerfState {
  fixture: string
  ready: boolean
  /** 首屏可交互耗时（ms，自 timeOrigin 起算） */
  interactiveMs: number
  /** buildScoreRows 纯函数耗时（ms） */
  layoutMs: number
  rows: number
  noteEvents: number
  /** 拖拽产生的 move 回调次数 */
  moveCalls: number
  /** 拖拽手势 pointerdown→pointerup 时长（ms） */
  dragGestureMs: number
  /** JS 堆占用（MB，Performance.memory 可用时） */
  heapUsedMb: number | null
  startProbe: () => void
  stopProbe: () => FrameProbeResult
  scrollProbe: (frames: number, deltaPx: number) => Promise<FrameProbeResult>
}

declare global {
  interface Window {
    __PERF__?: PerfState
  }
}

const params = new URLSearchParams(window.location.search)
const fixtureName = params.get('fixture') === '2000x16' ? '2000x16' : '500x8'
const score = (fixtureName === '2000x16' ? score200016 : score5008) as unknown as Score

const perf: PerfState = {
  fixture: fixtureName,
  ready: false,
  interactiveMs: 0,
  layoutMs: 0,
  rows: 0,
  noteEvents:
    score.melody.length +
    (score.accompaniment_tracks ?? []).reduce((sum, track) => sum + (track.events ?? []).length, 0),
  moveCalls: 0,
  dragGestureMs: 0,
  heapUsedMb: null,
  startProbe: () => undefined,
  stopProbe: () => ({ fps: 0, frames: 0, durationMs: 0, maxFrameMs: 0 }),
  scrollProbe: async () => ({ fps: 0, frames: 0, durationMs: 0, maxFrameMs: 0 }),
}

window.__PERF__ = perf

// --- 行级布局耗时（与 StaffScore 内 useMemo 同口径） ----------------------
const layoutStart = performance.now()
const rows = buildScoreRows(score, 16)
perf.layoutMs = performance.now() - layoutStart
perf.rows = rows.length

// --- rAF 帧探针 -----------------------------------------------------------
let probeFrames = 0
let probeStartTs = 0
let probeLastTs = 0
let probeMaxFrame = 0
let probeHandle = 0

function probeLoop(): void {
  const now = performance.now()
  probeMaxFrame = Math.max(probeMaxFrame, now - probeLastTs)
  probeLastTs = now
  probeFrames += 1
  probeHandle = requestAnimationFrame(probeLoop)
}

function finishProbe(): FrameProbeResult {
  if (probeHandle) cancelAnimationFrame(probeHandle)
  probeHandle = 0
  const durationMs = performance.now() - probeStartTs
  return {
    fps: durationMs > 0 ? Math.round((probeFrames / durationMs) * 1000 * 10) / 10 : 0,
    frames: probeFrames,
    durationMs: Math.round(durationMs * 10) / 10,
    maxFrameMs: Math.round(probeMaxFrame * 10) / 10,
  }
}

perf.startProbe = () => {
  probeFrames = 0
  probeMaxFrame = 0
  probeStartTs = performance.now()
  probeLastTs = probeStartTs
  probeHandle = requestAnimationFrame(probeLoop)
}
perf.stopProbe = finishProbe

perf.scrollProbe = (frames, deltaPx) =>
  new Promise((resolveProbe) => {
    const container = document.querySelector<HTMLElement>('[data-testid="staff-scroll"]')
    probeFrames = 0
    probeMaxFrame = 0
    probeStartTs = performance.now()
    probeLastTs = probeStartTs
    let remaining = frames
    const step = (): void => {
      const now = performance.now()
      probeMaxFrame = Math.max(probeMaxFrame, now - probeLastTs)
      probeLastTs = now
      probeFrames += 1
      if (container) container.scrollTop += deltaPx
      remaining -= 1
      if (remaining <= 0) {
        resolveProbe(finishProbe())
        return
      }
      probeHandle = requestAnimationFrame(step)
    }
    probeHandle = requestAnimationFrame(step)
  })

// --- 拖拽手势计时（真实指针事件；capture 阶段先于业务处理器） -------------
let pointerDownTs = 0
document.addEventListener(
  'pointerdown',
  () => {
    pointerDownTs = performance.now()
  },
  true,
)
document.addEventListener(
  'pointerup',
  () => {
    if (pointerDownTs > 0) {
      perf.dragGestureMs = Math.round((performance.now() - pointerDownTs) * 10) / 10
      pointerDownTs = 0
    }
  },
  true,
)

const container = document.getElementById('perf-root')
if (!container) throw new Error('缺少 #perf-root 挂载点')
container.style.height = '100vh'

createRoot(container).render(
  <StaffScore
    score={score}
    selection={{ trackId: 'melody', noteIndex: null, chordIndex: null }}
    beat={0}
    onSelectNote={() => undefined}
    onSelectChord={() => undefined}
    onAddNote={() => undefined}
    onMoveNote={() => {
      perf.moveCalls += 1
    }}
    onEditLyric={() => undefined}
  />,
)

// 双 rAF：等待 React 提交与 VexFlow 行级绘制完成后的首个可交互帧
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
    perf.heapUsedMb = memory ? Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10 : null
    perf.interactiveMs = Math.round(performance.now() * 10) / 10
    perf.ready = true
  })
})
