/**
 * R22 性能预算浏览器实测（Playwright Chromium）。
 *
 * 口径说明（软 / 硬门禁必须分清，见下方 FPS_GATE 注释）：
 * - 首屏：本文件运行在 Vite dev server 上（未执行 `npm run build`），数字含 dev 模式 ESM
 *   模块加载开销，**仅记录、不作门禁**；生产 `/ui/` 口径由构建后复测承接。
 * - 滚动 / 拖拽帧率：真实浏览器渲染结果，采用「记录 + 软门禁」——低于预算只告警不失败；
 *   仅低于 `ABNORMAL_FPS_FLOOR`（15fps）才判失败，保留「功能性卡死」这一真实回归信号。
 * - 副作用隔离：证据默认写 `frontend/test-results/perf/<YYYYMMDD>/`（已被 .gitignore 忽略）；
 *   仅当显式设置 `VW_PERF_REPORT_DIR` 时才写入该目录，测试不再污染 `.trae/documents/`。
 */
import { test, expect, chromium } from '@playwright/test'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Chromium 解析：优先用与 @playwright/test 匹配的版本；匹配版本未安装时，
 * 回退到 ms-playwright 目录下已安装的最高版本（Windows chrome-win64）。
 * 两者都不存在 → 全部 SKIP（不伪造数值）。
 */
function resolveChromium(): { path: string; source: string } | null {
  const preferred = chromium.executablePath()
  if (existsSync(preferred)) return { path: preferred, source: 'playwright-matching' }

  const browsersRoot =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '')
  if (!browsersRoot || !existsSync(browsersRoot)) return null
  const candidates = readdirSync(browsersRoot)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((left, right) => Number(right.split('-')[1]) - Number(left.split('-')[1]))
  for (const name of candidates) {
    const executable =
      process.platform === 'win32'
        ? join(browsersRoot, name, 'chrome-win64', 'chrome.exe')
        : process.platform === 'darwin'
          ? join(browsersRoot, name, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
          : join(browsersRoot, name, 'chrome-linux', 'chrome')
    if (existsSync(executable)) return { path: executable, source: `fallback-${name}` }
  }
  return null
}

const CHROMIUM = resolveChromium()
const BROWSER_READY = CHROMIUM !== null
const CHROMIUM_PATH = CHROMIUM?.path ?? chromium.executablePath()

if (CHROMIUM && CHROMIUM.source !== 'playwright-matching') {
  test.use({ launchOptions: { executablePath: CHROMIUM.path } })
}

/**
 * 证据目录（10#8）：默认落在 `frontend/test-results/perf/<YYYYMMDD>/`（.gitignore 已忽略），
 * 仅当显式设置 `VW_PERF_REPORT_DIR` 时才写到指定目录（需要归档证据时手动指定）。
 * 不再默认写 `.trae/documents/test_reports/`——测试副作用不应改动受版本管理的证据目录。
 */
const DEFAULT_REPORT_DIR = resolve(
  process.cwd(),
  'test-results',
  'perf',
  formatDate(new Date()),
)
const REPORT_DIR_OVERRIDE = (process.env.VW_PERF_REPORT_DIR ?? '').trim()
const REPORT_DIR = REPORT_DIR_OVERRIDE ? resolve(REPORT_DIR_OVERRIDE) : DEFAULT_REPORT_DIR
const REPORT_DIR_SOURCE = REPORT_DIR_OVERRIDE ? 'VW_PERF_REPORT_DIR' : 'default(test-results/perf)'

const BUDGET = {
  firstScreen500_8Ms: 800,
  firstScreen2000_16Ms: 2500,
  scrollFps: 45,
  dragFps: 55,
  heapMb: 400,
} as const

/**
 * 帧率门禁口径（软 / 硬分开，禁止混称）：
 *
 * - 软门禁（预算）：滚动 ≥45fps、拖拽 ≥55fps。低于预算只产 `warning` annotation + `console.warn`，
 *   **用例不失败**。理由：帧率强依赖 GPU、虚拟显示器、后台负载，同一份代码在无独显的远程会话
 *   与本机之间可差 2 倍以上，硬卡必然 flaky。
 * - 硬门禁（异常下限）：低于 `ABNORMAL_FPS_FLOOR` 判失败。15fps 约为「每 4 帧丢 3 帧」，
 *   是肉眼可见的功能性顿挫，属回归而非机器差异；即使无 GPU 的无头环境也应高于该值。
 */
const ABNORMAL_FPS_FLOOR = 15

interface HarnessSnapshot {
  fixture: string
  ready: boolean
  interactiveMs: number
  layoutMs: number
  rows: number
  noteEvents: number
  heapUsedMb: number | null
}

interface ProbeResult {
  fps: number
  frames: number
  durationMs: number
  maxFrameMs: number
}

const results: Record<string, unknown> = {}

function formatDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

/**
 * 帧率判定：先软后硬。
 * 返回记录用的判定结果，调用方写入 evidence 的 checks 段（便于事后区分「告警」与「失败」）。
 */
function applyFpsGate(
  kind: 'scroll' | 'drag',
  fps: number,
  budget: number,
): { softPass: boolean; hardPass: boolean } {
  const value = Math.round(fps * 10) / 10
  if (value >= budget) return { softPass: true, hardPass: true }

  const softMessage = `${kind}Fps=${value} 低于记录预算 ${budget}fps（软门禁：仅告警，不判失败）`
  test.info().annotations.push({ type: 'warning', description: softMessage })
  console.warn(`[perf][WARN] ${softMessage}`)

  if (value < ABNORMAL_FPS_FLOOR) {
    expect(
      value,
      `${kind}Fps=${value} 低于异常下限 ${ABNORMAL_FPS_FLOOR}fps`
        + '（硬门禁：属功能性卡顿回归，不接受机器差异解释）',
    ).toBeGreaterThanOrEqual(ABNORMAL_FPS_FLOOR)
  }
  return { softPass: false, hardPass: value >= ABNORMAL_FPS_FLOOR }
}

/** 终端摘要：不落盘也能看到口径与关键数字（证据链不只依赖文件）。 */
function printSummary(): void {
  console.log(`[perf][summary] report_dir=${REPORT_DIR}（source=${REPORT_DIR_SOURCE}）`)
  console.log(
    '[perf][summary] 口径：首屏 / JS 堆仅记录；'
      + `滚动≥${BUDGET.scrollFps}fps、拖拽≥${BUDGET.dragFps}fps 为软门禁（低于仅告警）；`
      + `滚动/拖拽<${ABNORMAL_FPS_FLOOR}fps 为硬门禁（判失败）`,
  )
  if (!BROWSER_READY) {
    console.log(`[perf][summary] status=SKIP（Chromium 未就绪：${CHROMIUM_PATH}）`)
    return
  }
  for (const [key, raw] of Object.entries(results)) {
    if (raw === null || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    if (key.startsWith('harness_')) {
      const scroll = record.scroll as ProbeResult | undefined
      const drag = record.drag as ProbeResult | undefined
      const checks = (record.checks ?? {}) as Record<string, unknown>
      console.log(
        `[perf][summary] ${key} interactive=${String(record.interactiveMs)}ms`
          + ` rows=${String(record.rows)} heapPeak=${String(record.heap_peak_mb)}MB`
          + ` scrollFps=${String(scroll?.fps)} dragFps=${String(drag?.fps)}`
          + ` soft(scroll/drag)=${String(checks.scroll_fps_soft_pass)}/${String(checks.drag_fps_soft_pass)}`
          + ` hardFloor(${ABNORMAL_FPS_FLOOR}fps)=${String(checks.scroll_fps_hard_floor_pass)}`
          + `/${String(checks.drag_fps_hard_floor_pass)}`,
      )
    } else if (key === 'real_app') {
      console.log(
        `[perf][summary] real_app tti=${String(record.first_screen_tti_ms)}ms`
          + ` keyboard=${String(record.keyboard_interaction_ms)}ms`,
      )
    }
  }
}

function writeEvidence(): void {
  mkdirSync(REPORT_DIR, { recursive: true })
  writeFileSync(
    resolve(REPORT_DIR, 'e2e_bench.json'),
    `${JSON.stringify(
      {
        task: 'T14 性能预算与优化证据',
        requirement: 'R22',
        generated_at: new Date().toISOString(),
        report_dir: REPORT_DIR,
        report_dir_source: REPORT_DIR_SOURCE,
        fps_gate: {
          soft_budgets: { scrollFps: BUDGET.scrollFps, dragFps: BUDGET.dragFps },
          hard_floor_fps: ABNORMAL_FPS_FLOOR,
          policy: '预算为软门禁（低于仅 warning）；低于异常下限为硬门禁（判失败）',
        },
        environment: BROWSER_READY
          ? {
              browser: CHROMIUM_PATH,
              browser_source: CHROMIUM?.source ?? 'unknown',
              server: 'vite dev server（非生产 /ui/ 构建）',
              base_url: 'http://127.0.0.1:5173',
              playwright_config: 'frontend/playwright.config.ts',
            }
          : {
              browser_not_ready: CHROMIUM_PATH,
              status: 'SKIP — Playwright Chromium 未就绪',
            },
        budgets: BUDGET,
        results,
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

async function measureHarness(
  page: import('@playwright/test').Page,
  fixture: '500x8' | '2000x16',
  firstScreenBudgetMs: number,
): Promise<void> {
  await page.goto(`/perf-harness.html?fixture=${fixture}`)
  await page.waitForFunction(() => window.__PERF__?.ready === true, undefined, { timeout: 150_000 })

  const snapshot = (await page.evaluate(() => {
    const perf = window.__PERF__!
    return {
      fixture: perf.fixture,
      ready: perf.ready,
      interactiveMs: perf.interactiveMs,
      layoutMs: perf.layoutMs,
      rows: perf.rows,
      noteEvents: perf.noteEvents,
      heapUsedMb: perf.heapUsedMb,
    }
  })) as HarnessSnapshot

  const scroll = (await page.evaluate(() => window.__PERF__!.scrollProbe(40, 40))) as ProbeResult

  // 复位滚动并做一次真实拖拽：row 0 旋律第 1 个音符 → 右移 120px
  await page.evaluate(() => {
    const container = document.querySelector<HTMLElement>('[data-testid="staff-scroll"]')
    if (container) container.scrollTop = 0
  })
  const hitArea = page.locator('[data-testid="staff-row-hit-0"]')
  const box = await hitArea.boundingBox()
  if (!box) throw new Error(`fixture=${fixture} 未找到 row 0 命中层`)
  const anchors = (await hitArea.getAttribute('data-melody-anchors')) ?? ''
  // 锚点格式 `index:x:y`（#28 起命中判定为二维，必须用真实 y，不能用固定 40）
  const firstAnchor = anchors.split(',')[0] ?? ''
  const [, anchorX, anchorY] = firstAnchor.split(':')
  const firstAnchorX = Number(anchorX ?? 96)
  const firstAnchorY = Number(anchorY ?? 40)

  await page.evaluate(() => window.__PERF__!.startProbe())
  await page.mouse.move(box.x + firstAnchorX, box.y + firstAnchorY)
  await page.mouse.down()
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(box.x + firstAnchorX + step * 10, box.y + firstAnchorY)
  }
  await page.mouse.up()
  const drag = (await page.evaluate(() => window.__PERF__!.stopProbe())) as ProbeResult
  const interaction = (await page.evaluate(() => {
    const perf = window.__PERF__!
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
    return {
      moveCalls: perf.moveCalls,
      dragGestureMs: perf.dragGestureMs,
      heapUsedMbAfter: memory ? Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10 : null,
    }
  })) as { moveCalls: number; dragGestureMs: number; heapUsedMbAfter: number | null }

  // 常驻内存：Performance.memory 采样 3 次取峰值（浏览器进程 RSS 口径未测，见 summary）
  const heapSamples = (await page.evaluate(async () => {
    const samples: number[] = []
    for (let index = 0; index < 3; index += 1) {
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
      if (memory) samples.push(Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10)
      await new Promise((resolveSample) => setTimeout(resolveSample, 100))
    }
    return samples
  })) as number[]
  const heapPeakMb = heapSamples.length ? Math.max(...heapSamples) : null

  expect(snapshot.ready).toBe(true)
  expect(snapshot.noteEvents).toBe(fixture === '500x8' ? 500 : 2000)
  expect(snapshot.rows).toBeGreaterThan(0)
  expect(interaction.moveCalls).toBeGreaterThan(0)
  // 帧率：预算为软门禁（低于仅 warning），仅低于 ABNORMAL_FPS_FLOOR 才判失败
  const scrollGate = applyFpsGate('scroll', scroll.fps, BUDGET.scrollFps)
  const dragGate = applyFpsGate('drag', drag.fps, BUDGET.dragFps)

  results[`harness_${fixture}`] = {
    ...snapshot,
    scroll,
    drag,
    interaction,
    heap_samples_mb: heapSamples,
    heap_peak_mb: heapPeakMb,
    checks: {
      first_screen_pass: snapshot.interactiveMs <= firstScreenBudgetMs,
      first_screen_budget_ms: firstScreenBudgetMs,
      first_screen_scope: 'dev server 口径（含 Vite 模块加载）仅记录；生产 /ui/ 构建后复测',
      scroll_fps_soft_pass: scrollGate.softPass,
      drag_fps_soft_pass: dragGate.softPass,
      scroll_fps_hard_floor_pass: scrollGate.hardPass,
      drag_fps_hard_floor_pass: dragGate.hardPass,
      fps_soft_budget: { scrollFps: BUDGET.scrollFps, dragFps: BUDGET.dragFps },
      fps_hard_floor: ABNORMAL_FPS_FLOOR,
      fps_gate_scope: '预算=软门禁（低于仅 warning）；<15fps=硬门禁（判失败）',
      js_heap_pass: heapPeakMb !== null && heapPeakMb <= BUDGET.heapMb,
      js_heap_scope: 'Performance.memory JS 堆（采样 3 次峰值）仅记录；浏览器进程 RSS 未测',
    },
  }
}

test.describe('R22 性能预算（浏览器实测）', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(200_000)

  test.skip(!BROWSER_READY, `Playwright Chromium 未就绪（${CHROMIUM_PATH}），性能 E2E 全部 SKIP`)

  test('预热：开发服务器模块编译与首屏缓存', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('tablist')).toBeVisible()
    await page.goto('/perf-harness.html?fixture=500x8')
    await page.waitForFunction(() => window.__PERF__?.ready === true, undefined, { timeout: 150_000 })
  })

  test('真实应用首屏可交互 + 键盘交互（Mock 模式，dev server）', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('tablist')).toBeVisible()
    const firstScreen = (await page.evaluate(() => ({
      ttiMs: Math.round(performance.now() * 10) / 10,
      nav: performance.getEntriesByType('navigation')[0]?.toJSON() ?? null,
    }))) as { ttiMs: number; nav: Record<string, unknown> | null }

    // 键盘交互：Ctrl+K 打开命令面板的端到端等待时间（含 Playwright IPC）
    await page.evaluate(() => {
      ;(window as unknown as { __PERF_KEY_T0__: number }).__PERF_KEY_T0__ = performance.now()
    })
    await page.keyboard.press('Control+K')
    await expect(page.getByRole('dialog')).toBeVisible()
    const keyboardLatencyMs = (await page.evaluate(
      () => Math.round((performance.now() - (window as unknown as { __PERF_KEY_T0__: number }).__PERF_KEY_T0__) * 10) / 10,
    )) as number
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()

    results.real_app = {
      first_screen_tti_ms: firstScreen.ttiMs,
      navigation_timing: firstScreen.nav,
      keyboard_interaction_ms: keyboardLatencyMs,
      note: 'dev server 口径，含 Vite 模块加载，仅记录；生产 /ui/ 口径由构建后复测承接',
    }
  })

  test('500 音符 / 8 轨：首屏 ≤800ms（记录）、滚动 45fps / 拖拽 55fps（软门禁，硬下限 15fps）', async ({ page }) => {
    await measureHarness(page, '500x8', BUDGET.firstScreen500_8Ms)
  })

  test('2000 音符 / 16 轨：首屏 ≤2.5s（记录）、滚动 45fps / 拖拽 55fps（软门禁，硬下限 15fps）', async ({ page }) => {
    await measureHarness(page, '2000x16', BUDGET.firstScreen2000_16Ms)
  })

  test.afterAll(() => {
    if (BROWSER_READY) writeEvidence()
  })
})

test.afterAll(() => {
  if (!BROWSER_READY) writeEvidence()
  printSummary()
})
