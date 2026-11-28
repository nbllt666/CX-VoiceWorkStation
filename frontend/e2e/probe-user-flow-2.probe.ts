import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const BASE = 'http://127.0.0.1:8299'
const OUT = resolve(
  process.cwd(),
  '..',
  '.trae',
  'documents',
  'test_reports',
  'ui_fix_20261128',
  'flow2',
)

/**
 * 第二轮真实用户剧本（比第一轮更深）：
 * 和弦骨架 → auto 轨（自动编排）→ 打击乐轨（manual + 鼓点）→ 音量/独奏/静音
 * → 旋律音高/拍数/歌词 → Esc/Ctrl+Z/Ctrl+Shift+Z/Delete → 循环与播放中改 BPM
 * → 校验 → 导出 MIDI → 草稿库切换 → 刷新恢复 → 英文切换
 */
test('模拟真实用户第二轮：和弦/打击乐/循环/快捷键/草稿切换/刷新', async ({ page, request }) => {
  test.setTimeout(300000)
  mkdirSync(OUT, { recursive: true })
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('request', (req) => {
    if (req.url().includes('/commands') && req.method() === 'POST') {
      console.log(`CMD_REQ ${req.postData()}`)
    }
  })

  const created: string[] = []
  let reloadLyricVisible = false
  let guardToastSeen = false
  const step = (name: string) => console.log(`STEP ${name}`)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${BASE}/ui/#/compose`)
  await expect(page.getByTestId('compose-workspace')).toBeVisible({ timeout: 60000 })

  // 1) 新建草稿
  step('create-draft')
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible({ timeout: 30000 })
  const badgeText = (await page.getByTestId('compose-draft-badge').innerText()).trim()
  const draftShortId = badgeText.replace(/[^0-9a-f]/g, '').slice(0, 8)
  console.log(`DRAFT_SHORT_ID ${draftShortId}`)
  await page.screenshot({ path: join(OUT, '20-create-draft.png') })

  // 2) 四个和弦构成骨架
  step('add-chords')
  for (const chord of ['C', 'Am', 'F', 'G']) {
    await page.getByLabel('和弦名').fill(chord)
    await page.getByLabel('拍数').last().fill('4')
    await page.getByRole('button', { name: '添加', exact: true }).click()
    await page.waitForTimeout(350)
  }
  await expect(page.getByText('4 events').or(page.getByText(/和弦/)).first()).toBeVisible({
    timeout: 10000,
  })

  // 3) 新增 auto 钢琴轨：有和弦骨架应自动编排出事件
  step('add-auto-track')
  await page.getByRole('button', { name: '新增轨道' }).first().click()
  await page.getByLabel('轨道名称').fill('钢琴')
  const addSubmit = page.getByRole('button', { name: '新增轨道' })
  await addSubmit.last().click()
  const pianoRow = page.locator('[data-testid^="track-row-"]').filter({ hasText: '钢琴' }).first()
  await expect(pianoRow).toBeVisible({ timeout: 20000 })
  await expect(page.getByText(/尚无和弦骨架/)).toHaveCount(0)
  const eventLine = page.getByText(/\d+ events/)
  await expect(eventLine).toBeVisible({ timeout: 15000 })
  const eventsText = await eventLine.innerText()
  console.log(`PIANO_EVENTS ${eventsText}`)
  expect(Number((eventsText.match(/(\d+) events/) ?? [])[1] ?? 0)).toBeGreaterThan(0)
  await page.screenshot({ path: join(OUT, '21-auto-track-arranged.png') })

  // 4) 打击乐轨（manual）+ 两次鼓点
  step('add-percussion')
  await page.getByRole('button', { name: '新增轨道' }).first().click()
  await page.getByLabel('轨道名称').fill('鼓')
  await page.getByLabel('音色').last().selectOption('-1')
  await page.getByLabel('模式').last().selectOption('manual')
  await page.getByRole('button', { name: '新增轨道' }).last().click()
  // 行文本会包含音色下拉的全部 option（含「鼓键」），故按服务端 track id 精确定位
  const listForTrack = (await (await request.get(`${BASE}/api/music/drafts`)).json()) as Array<{
    draft_id: string
  }>
  const liveDraftId = listForTrack.find((item) => item.draft_id.startsWith(draftShortId))?.draft_id
  const liveDraft = (await (
    await request.get(`${BASE}/api/music/drafts/${liveDraftId}`)
  ).json()) as { snapshot?: { accompaniment_tracks?: Array<{ id: string; program: number }> } }
  const drumTrackId = liveDraft.snapshot?.accompaniment_tracks?.at(-1)?.id ?? ''
  console.log(`DRUM_TRACK_ID ${drumTrackId}`)
  const drumRow = page.getByTestId(`track-row-${drumTrackId}`)
  await expect(drumRow).toBeVisible({ timeout: 20000 })
  await drumRow.getByRole('button', { name: '插入鼓点' }).click()
  await page.waitForTimeout(400)
  await drumRow.getByRole('button', { name: '插入鼓点' }).click()
  await page.waitForTimeout(500)
  // 事件数展示在检查器（选中轨道后），不在轨道行
  await drumRow.locator('button').first().click()
  await expect(page.getByText(/2 events/)).toBeVisible({ timeout: 15000 })

  // 5) 音量 80（键盘真实交互 + 300ms 防抖后提交）
  step('track-volume')
  const volumeInput = drumRow.locator('input[type="range"]').first()
  await volumeInput.focus()
  for (let index = 0; index < 20; index += 1) {
    await volumeInput.press('ArrowLeft')
  }
  await page.waitForTimeout(1000)
  console.log(`VOLUME_VALUE ${await volumeInput.inputValue()}`)

  // 6) 独奏 / 静音
  step('solo-mute')
  await drumRow.getByRole('button', { name: '独奏' }).click()
  await expect(drumRow.getByRole('button', { name: '独奏' })).toHaveAttribute('aria-pressed', 'true')
  await drumRow.getByRole('button', { name: '静音' }).click()
  await expect(drumRow.getByRole('button', { name: '静音' })).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: join(OUT, '22-percussion.png') })

  // 7) 旋律编辑：音高 / 拍数 / 歌词
  step('melody-edit')
  const row0 = page.getByTestId('score-row-0')
  await row0.click({ position: { x: 60, y: 60 } })
  await expect(page.getByLabel('音高')).toBeEnabled({ timeout: 10000 })
  await page.getByLabel('音高').fill('D4')
  await page.getByLabel('音高').press('Enter')
  await page.waitForTimeout(400)
  await page.getByLabel('拍数').first().fill('2')
  await page.getByLabel('拍数').first().press('Enter')
  await page.waitForTimeout(400)
  await page.getByLabel('歌词').first().fill('春')
  await page.getByLabel('歌词').first().press('Enter')
  await page.waitForTimeout(500)
  await expect(page.getByText('春').first()).toBeVisible({ timeout: 15000 })
  await page.screenshot({ path: join(OUT, '23-melody.png') })

  // 8) Esc 取消选择 / Ctrl+Z 撤销 / Ctrl+Shift+Z 重做
  step('shortcuts')
  await page.locator('[data-testid="workspace-dockview"]').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Escape')
  await expect(page.getByLabel('音高')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(600)
  await page.keyboard.press('Control+Shift+z')
  await page.waitForTimeout(600)

  // 9) 新增第二个音符后 Delete 删除，再撤销恢复
  step('delete-note')
  const versionText = async () => (await page.getByTestId('compose-version').innerText()).trim()
  await row0.click({ position: { x: 320, y: 60 } })
  await page.waitForTimeout(800)
  const selectionText = await page
    .getByText(/音符序号/)
    .innerText()
    .catch(() => 'none')
  console.log(`ADDED_NOTE_SELECTION ${selectionText}`)
  await page.keyboard.press('Delete')
  await page.waitForTimeout(900)
  const afterDeleteVersion = await versionText()
  console.log(`AFTER_DELETE version=${afterDeleteVersion}`)
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(900)
  console.log(`AFTER_UNDO version=${await versionText()}`)
  await expect(page.getByText('春').first()).toBeVisible({ timeout: 15000 })

  // 10) 循环 + 播放 + 播放中改 BPM + 停止
  step('loop-bpm')
  await page.getByRole('button', { name: '循环', exact: true }).click()
  await expect(page.getByRole('button', { name: '循环', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByLabel('循环终点').fill('2')
  await page.getByLabel('循环终点').press('Enter')
  await page.getByRole('button', { name: '播放', exact: true }).click()
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 15000 },
  )
  await page.waitForTimeout(700)
  await page.getByLabel('BPM').fill('100')
  await page.getByLabel('BPM').press('Enter')
  await expect(page.getByText(/停止后应用 100 BPM/)).toBeVisible({ timeout: 10000 })
  await page.screenshot({ path: join(OUT, '24-loop-playing.png') })
  await page.getByRole('button', { name: '暂停', exact: true }).click()
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByLabel('BPM')).toHaveValue('100')
  await expect(page.getByTestId('transport-position')).toContainText('0 /')

  // 11) 草稿校验
  step('validate')
  await page.getByRole('button', { name: '校验', exact: true }).click()
  await expect(page.getByText('校验通过')).toBeVisible({ timeout: 30000 })
  await page.screenshot({ path: join(OUT, '25-validated.png') })

  // 12) 导出 MIDI
  step('export-midi')
  const exportResponse = page.waitForResponse(
    (response) => response.url().includes('/export') && response.request().method() === 'POST',
    { timeout: 120000 },
  )
  await page.getByRole('button', { name: '导出 MIDI' }).click()
  const exported = await exportResponse
  console.log(`EXPORT_STATUS ${exported.status()}`)
  expect(exported.ok()).toBe(true)
  await expect(page.getByText('导出已开始')).toBeVisible({ timeout: 30000 })

  // 13) 草稿库：新建第二草稿，再切回第一份
  step('draft-library')
  await page.getByRole('button', { name: '草稿库', exact: true }).click()
  const library = page.getByRole('region', { name: '草稿库' }).first()
  await expect(library).toBeVisible({ timeout: 15000 })
  await expect(library.getByText('当前')).toBeVisible()
  await page.screenshot({ path: join(OUT, '26-library.png') })
  await library.getByRole('button', { name: '新建草稿' }).click()
  await page.waitForTimeout(1200)
  const secondBadge = (await page.getByTestId('compose-draft-badge').innerText()).trim()
  const secondShortId = secondBadge.replace(/[^0-9a-f]/g, '').slice(0, 8)
  console.log(`SECOND_BADGE ${secondBadge}`)
  const firstItem = library.locator('li').filter({ hasText: draftShortId }).first()
  await expect(firstItem).toBeVisible({ timeout: 15000 })
  await firstItem.getByRole('button', { name: '载入' }).click()
  await expect(page.getByText('春').first()).toBeVisible({ timeout: 20000 })

  // 14) 刷新页面：应自动恢复上次草稿
  step('reload')
  const beforeReload = (await page.getByTestId('compose-draft-badge').innerText()).trim()
  await page.reload()
  await expect(page.getByTestId('compose-workspace')).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible({ timeout: 30000 })
  await expect(page.getByText('已恢复上次草稿')).toBeVisible({ timeout: 20000 })
  await expect(page.getByText('春').first()).toBeVisible({ timeout: 20000 })
  reloadLyricVisible = (await page.getByText('春').count()) > 0
  const afterReloadBadge = (await page.getByTestId('compose-draft-badge').innerText()).trim()
  console.log(`RELOAD_RESULT before=${beforeReload} after=${afterReloadBadge}`)
  expect(afterReloadBadge).toBe(beforeReload)
  await page.screenshot({ path: join(OUT, '27-reloaded.png') })

  // 14b) 删除到只剩一个主旋律音符时给出可读提示，且不再发无效命令
  step('last-note-guard')
  await row0.click({ position: { x: 60, y: 60 } })
  await expect(page.getByLabel('音高')).toBeEnabled({ timeout: 10000 })
  await page.keyboard.press('Delete')
  await page.waitForTimeout(900)
  await row0.click({ position: { x: 60, y: 60 } })
  await expect(page.getByLabel('音高')).toBeEnabled({ timeout: 10000 })
  const guardVersion = await versionText()
  await page.keyboard.press('Delete')
  await expect(page.getByText('主旋律至少保留一个音符')).toBeVisible({ timeout: 10000 })
  guardToastSeen = await page.getByText('主旋律至少保留一个音符').isVisible()
  await page.waitForTimeout(600)
  expect(await versionText()).toBe(guardVersion)
  await page.screenshot({ path: join(OUT, '27b-last-note-guard.png') })

  // 15) 切换英文，检查是否有未翻译的原始 key
  step('english')
  await page.getByRole('button', { name: '切换语言' }).click()
  await page.waitForTimeout(900)
  const rawKeys = await page.evaluate(() =>
    (document.body.innerText.match(/(?:compose|workspace|common)\.[a-zA-Z0-9_.]+/g) ?? []).slice(0, 8),
  )
  console.log(`RAW_I18N_KEYS ${JSON.stringify(rawKeys)}`)
  await page.screenshot({ path: join(OUT, '28-english.png') })
  await page.getByRole('button', { name: 'Toggle language' }).click()
  await page.waitForTimeout(500)

  // 16) 服务端快照核对 + 清理
  step('verify-api')
  const listResp = await request.get(`${BASE}/api/music/drafts`)
  const list = (await listResp.json()) as Array<{ draft_id: string; updated_at: string }>
  const sorted = [...list].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
  // 只认本次脚本创建的两份草稿（按徽标前缀），避免误删运行期间用户新建的草稿
  const ownedPrefixes = [...new Set([draftShortId, secondShortId])].filter(Boolean)
  const owned = sorted.filter((item) =>
    ownedPrefixes.some((prefix) => item.draft_id.startsWith(prefix)),
  )
  owned.forEach((item) => created.push(item.draft_id))
  const targetId = owned[0]?.draft_id
  expect(targetId, '未找到本次脚本创建的草稿').toBeTruthy()
  const draftResp = await request.get(`${BASE}/api/music/drafts/${targetId}`)
  const draft = (await draftResp.json()) as {
    snapshot?: {
      chords?: unknown[]
      melody?: Array<{ pitch?: string; beats?: number; lyric?: string }>
      accompaniment_tracks?: Array<{ program: number; volume?: number; events?: unknown[] }>
    }
  }
  const summary = {
    draftId: targetId,
    chords: draft.snapshot?.chords?.length ?? 0,
    melody: draft.snapshot?.melody,
    tracks: draft.snapshot?.accompaniment_tracks?.map((track) => ({
      program: track.program,
      volume: track.volume,
      events: track.events?.length ?? 0,
    })),
    reloadRestored: afterReloadBadge === beforeReload,
    reloadLyricVisible,
    lastNoteGuard: guardToastSeen,
    rawI18nKeys: rawKeys,
    consoleErrors: [...new Set(errors)],
  }
  console.log(`FLOW2_SUMMARY ${JSON.stringify(summary)}`)
  writeFileSync(join(OUT, 'flow2-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  expect(summary.chords).toBe(4)
  const percussion = summary.tracks?.find((track) => track.program === -1)
  expect(percussion?.events).toBe(2)
  expect(percussion?.volume).toBe(80)

  for (const id of created) {
    await request.delete(`${BASE}/api/music/drafts/${id}`)
  }
})
