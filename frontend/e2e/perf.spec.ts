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
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CHROMIUM_PATH = chromium.executablePath()
const BROWSER_READY = existsSync(CHROMIUM_PATH)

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

  await page.evaluate(() => window.__PERF__!.startProbe())
  await page.mouse.move(box.x + 50, box.y + 40)
  await page.mouse.down()
  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(box.x + 50 + step * 10, box.y + 40)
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

  expect(snapshot.ready).toBe(true)
  expect(snapshot.noteEvents).toBe(fixture === '500x8' ? 500 : 2000)
  expect(snapshot.rows).toBeGreaterThan(0)
  expect(interaction.moveCalls).toBeGreaterThan(0)

  results[`harness_${fixture}`] = {
    ...snapshot,
    scroll,
    drag,
    interaction,
    checks: {
      first_screen_pass: snapshot.interactiveMs <= firstScreenBudgetMs,
      first_screen_budget_ms: firstScreenBudgetMs,
      scroll_fps_pass: scroll.fps >= BUDGET.scrollFps,
      drag_fps_pass: drag.fps >= BUDGET.dragFps,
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
