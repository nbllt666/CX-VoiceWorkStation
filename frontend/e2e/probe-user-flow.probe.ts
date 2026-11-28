import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const BASE = 'http://127.0.0.1:8299'
const OUT = resolve(process.cwd(), '..', '.trae', 'documents', 'test_reports', 'ui_fix_20261128', 'flow')

test('模拟真实用户创作：建草稿→加轨→谱面编辑→播放→编排→重命名→删轨', async ({ page, request }) => {
  test.setTimeout(240000)
  mkdirSync(OUT, { recursive: true })
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (error) => errors.push(String(error)))

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${BASE}/ui/#/compose`)
  await expect(page.getByTestId('compose-workspace')).toBeVisible({ timeout: 60000 })

  // 1) 新建草稿
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible({ timeout: 30000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(OUT, '10-new-draft.png') })

  // 2) 新增 auto 轨（无和弦骨架 → 应提示而非静默空伴奏）
  await page.getByRole('button', { name: '新增轨道' }).first().click()
  await page.getByLabel('轨道名称').fill('钢琴')
  await page.getByRole('button', { name: '新增轨道' }).last().click()
  const trackRow = page.locator('[data-testid^="track-row-"]').first()
  await expect(trackRow).toBeVisible({ timeout: 20000 })
  await expect(page.getByText(/尚无和弦骨架/)).toBeVisible({ timeout: 10000 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, '11-auto-track-no-chords.png') })

  // 2b) 在检查器添加和弦骨架后重新编排
  await page.getByLabel('和弦名').fill('C')
  await page.getByRole('button', { name: '添加' }).click()
  await page.waitForTimeout(600)
  await trackRow.getByLabel('节奏型').selectOption('arpeggio')
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(OUT, '11b-arranged-with-chords.png') })

  // 3) 旋律编辑：选中首音 → 改时值 → 改歌词
  const row0 = page.getByTestId('score-row-0')
  await expect(row0).toBeVisible()
  await row0.click({ position: { x: 60, y: 60 } })
  const duration = page.getByTestId('staff-duration-select')
  await expect(duration).toBeEnabled({ timeout: 10000 })
  await duration.selectOption('0.5')
  const lyric = page.getByLabel('第 0 个音符歌词')
  await lyric.fill('星')
  await lyric.blur()
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, '12-melody-edit.png') })

  // 4) 空白处新增音符
  await row0.click({ position: { x: 300, y: 60 } })
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(OUT, '13-add-note.png') })

  // 5) 撤销 / 重做
  await page.getByRole('button', { name: '撤销' }).click()
  await page.getByRole('button', { name: '重做' }).click()
  await page.waitForTimeout(300)

  // 6) 播放 → 暂停 → 停止
  const diag = async (label: string) => {
    const info = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null
      const playBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="compose-transport-bar"] button[aria-pressed]',
      )
      const pos = document.querySelector('[data-testid="transport-position"]')?.textContent
      const statuses = Array.from(document.querySelectorAll('[role="status"]')).map((n) => n.textContent)
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).map((n) =>
        n.getAttribute('aria-label'),
      )
      return {
        activeTag: active?.tagName ?? null,
        activeLabel: active?.getAttribute('aria-label') ?? null,
        playPressed: playBtn?.getAttribute('aria-pressed') ?? null,
        playDisabled: playBtn?.disabled ?? null,
        playLabel: playBtn?.getAttribute('aria-label') ?? null,
        pos,
        statuses,
        dialogs,
      }
    })
    console.log(`DIAG ${label} ${JSON.stringify(info)}`)
    return info
  }
  await page.getByTestId('compose-transport-bar').click({ position: { x: 4, y: 4 } })
  await diag('before-space')
  await page.keyboard.press('Space')
  await page.waitForTimeout(1200)
  await diag('after-space')
  await page.screenshot({ path: join(OUT, '14-playing.png') })
  await expect(page.getByRole('button', { name: '暂停' })).toHaveAttribute('aria-pressed', 'true', {
    timeout: 8000,
  })
  await page.getByRole('button', { name: '停止', exact: true }).click()

  // 7) 编排：切换节奏型（auto 轨重新生成）
  await trackRow.getByLabel('节奏型').selectOption('arpeggio')
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(OUT, '15-arranged.png') })

  // 8) 重命名（伴奏轨 + 主旋律）
  await trackRow.getByRole('button', { name: '重命名' }).click()
  await page.getByLabel('轨道新名称').fill('电钢琴')
  await page.getByLabel('轨道新名称').press('Enter')
  await expect(page.getByRole('button', { name: /电钢琴/ })).toBeVisible({ timeout: 20000 })
  await page.getByTestId('rename-melody').click()
  await page.getByLabel('轨道新名称').fill('主唱')
  await page.getByLabel('轨道新名称').press('Enter')
  await expect(page.getByRole('button', { name: /主唱/ })).toBeVisible()
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, '16-renamed.png') })

  // 9) 删除轨道（确认）
  await trackRow.getByRole('button', { name: '删除轨道' }).click()
  await page.getByTestId('delete-track-dialog').getByRole('button', { name: '确认删除' }).click()
  await expect(page.locator('[data-testid^="track-row-"]')).toHaveCount(0)
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, '17-track-removed.png') })

  // 10) 紧凑布局
  await page.setViewportSize({ width: 900, height: 820 })
  await expect(page.getByTestId('compose-compact')).toBeVisible({ timeout: 20000 })
  await page.getByTestId('compact-tab-tracks').click()
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, '18-compact-tracks.png') })

  // 11) 服务端快照与清理
  const listResp = await request.get(`${BASE}/api/music/drafts`)
  const list = (await listResp.json()) as Array<{ draft_id: string; updated_at: string; title: string }>
  const latest = [...list].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))[0]
  const draftResp = await request.get(`${BASE}/api/music/drafts/${latest.draft_id}`)
  const draft = (await draftResp.json()) as {
    snapshot?: {
      melody_name?: string
      melody?: Array<{ pitch: string; beats: number; lyric?: string }>
      accompaniment_tracks?: Array<{ name: string; events?: unknown[] }>
    }
  }
  await request.delete(`${BASE}/api/music/drafts/${latest.draft_id}`)

  const summary = {
    latestDraft: latest,
    melody: draft.snapshot?.melody,
    melodyName: draft.snapshot?.melody_name,
    trackCount: draft.snapshot?.accompaniment_tracks?.length ?? 0,
    consoleErrors: [...new Set(errors)],
  }
  writeFileSync(join(OUT, 'flow-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.log(`FLOW_SUMMARY ${JSON.stringify(summary)}`)
})
