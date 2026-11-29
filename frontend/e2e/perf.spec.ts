/**
 * R22 性能预算浏览器实测（Playwright Chromium）。
 *
 * 口径说明：本文件运行在 Vite dev server 上（未执行 `npm run build`），
 * 首屏数字包含 dev 模式 ESM 模块加载开销，仅作为开发期参考；
 * 生产 `/ui/` 托管口径的首屏门禁由 T15 构建后复测。
 * 布局/拖拽/滚动为浏览器真实渲染结果，直接对照 R22 预算标记 PASS/FAIL。
 *
 * 证据落盘：.trae/documents/test_reports/perf_<YYYYMMDD>/e2e_bench.json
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

const PROJECT_ROOT = resolve(process.cwd(), '..')
const REPORT_DIR = resolve(
  PROJECT_ROOT,
  '.trae',
  'documents',
  'test_reports',
  `perf_${formatDate(new Date())}`,
)

const BUDGET = {
  firstScreen500_8Ms: 800,
  firstScreen2000_16Ms: 2500,
  scrollFps: 45,
  dragFps: 55,
  heapMb: 400,
} as const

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

function writeEvidence(): void {
  mkdirSync(REPORT_DIR, { recursive: true })
  writeFileSync(
    resolve(REPORT_DIR, 'e2e_bench.json'),
    `${JSON.stringify(
      {
        task: 'T14 性能预算与优化证据',
        requirement: 'R22',
        generated_at: new Date().toISOString(),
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
  // 滚动 / 拖拽 fps 为真实浏览器帧率，属于门禁项；首屏为 dev 口径仅记录
  expect(scroll.fps).toBeGreaterThanOrEqual(BUDGET.scrollFps)
  expect(drag.fps).toBeGreaterThanOrEqual(BUDGET.dragFps)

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
      first_screen_scope: 'dev server 口径（含 Vite 模块加载），生产 /ui/ 构建待 T15 复测',
      scroll_fps_pass: scroll.fps >= BUDGET.scrollFps,
      drag_fps_pass: drag.fps >= BUDGET.dragFps,
      js_heap_pass: heapPeakMb !== null && heapPeakMb <= BUDGET.heapMb,
      memory_scope: 'Performance.memory JS 堆（采样 3 次峰值）；浏览器进程 RSS 未测',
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
      note: 'dev server 口径，含 Vite 模块加载；生产 /ui/ 构建门禁在 T15 复测',
    }
  })

  test('500 音符 / 8 轨：首屏 ≤800ms、滚动 ≥45fps、拖拽 ≥55fps', async ({ page }) => {
    await measureHarness(page, '500x8', BUDGET.firstScreen500_8Ms)
  })

  test('2000 音符 / 16 轨：首屏 ≤2.5s、滚动 ≥45fps、拖拽 ≥55fps', async ({ page }) => {
    await measureHarness(page, '2000x16', BUDGET.firstScreen2000_16Ms)
  })

  test.afterAll(() => {
    if (BROWSER_READY) writeEvidence()
  })
})

test.afterAll(() => {
  if (!BROWSER_READY) writeEvidence()
})
