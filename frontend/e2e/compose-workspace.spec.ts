import { test, expect } from '@playwright/test'

/**
 * 作曲工作区交互（Mock 模式）：
 * 1) 走带与光标同步（标尺定位 / Space 播放 / 停止回循环起点）；
 * 2) 轨道联动（选择、谱面新增到该轨、删除确认）；
 * 3) 布局（面板显隐与重置、紧凑 Tab）。
 */

async function openMockDraft(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()
  await expect(page.getByTestId('compose-workspace')).toBeVisible()
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible()
}

async function beatValue(page: import('@playwright/test').Page): Promise<number> {
  const text = await page.getByTestId('transport-position').innerText()
  return Number.parseFloat(text.split('/')[0])
}

test('走带与光标：定位、Space 播放、停止回循环起点', async ({ page }) => {
  await openMockDraft(page)

  const position = page.getByTestId('transport-position')
  const seek = page.getByLabel('拍位跳转')

  // 标尺定位：输入拍位 → 播放头与谱面光标同步
  await seek.fill('2')
  await expect(position).toContainText('2 /')
  await expect(page.getByTestId('staff-playhead').first()).toBeVisible()

  // Space 播放：暂停按钮按下 + 拍位前进
  await page.getByTestId('compose-transport-bar').click({ position: { x: 4, y: 4 } })
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: '暂停' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => beatValue(page), { timeout: 8000 }).toBeGreaterThan(2)

  // 再按 Space 暂停（不回到起点）
  await page.keyboard.press('Space')
  await expect(page.getByRole('button', { name: '播放', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(await beatValue(page)).toBeGreaterThan(2)

  // 停止：无循环回到 0
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(position).toContainText('0 /')

  // 循环：开启并设起点 1.5；定位 3 后停止回到循环起点
  await page.getByRole('button', { name: '循环', exact: true }).click()
  await expect(page.getByRole('button', { name: '循环', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.getByLabel('循环起点').fill('1.5')
  await seek.fill('3')
  await expect(position).toContainText('3 /')
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(position).toContainText('1.5 /')
})

test('轨道联动：选择轨道、谱面新增落到该轨、删除需确认', async ({ page }) => {
  await openMockDraft(page)

  const version = page.getByTestId('compose-version')
  const track0 = page.getByTestId('track-row-trk_0')
  await expect(track0).toBeVisible()

  // 选择 trk_0 → 轨道行按下态 + 检查器同步显示当前选择
  await track0.getByRole('button', { name: /钢琴/ }).click()
  await expect(track0.getByRole('button', { name: /钢琴/ })).toHaveAttribute('aria-pressed', 'true')

  // 重命名：铅笔 → 输入新名 → Enter，行内名称与 version 同步更新
  const versionBeforeRename = (await version.innerText()).trim()
  await track0.getByTestId('rename-trk_0').click()
  const renameInput = track0.getByLabel('轨道新名称')
  await expect(renameInput).toHaveValue('钢琴')
  await renameInput.fill('电钢琴')
  await renameInput.press('Enter')
  await expect(track0.getByRole('button', { name: /电钢琴/ })).toBeVisible()
  await expect(version).not.toHaveText(versionBeforeRename)

  // 主旋律改名：track_id=melody 写入 score.melody_name
  await page.getByTestId('rename-melody').click()
  const melodyInput = page.getByLabel('轨道新名称')
  await melodyInput.fill('主唱')
  await melodyInput.press('Enter')
  await expect(page.getByRole('button', { name: /主唱/ })).toBeVisible()

  // 在 trk_0 的谱面行点击空白 → 新增事件（版本 +1）
  const before = (await version.innerText()).trim()
  const hitRow = page.getByTestId('staff-row-hit-0')
  await expect(hitRow).toBeVisible()
  // 主旋律块之后是伴奏轨块：点击第一条伴奏轨的空白区
  const hit = { x: 260, y: 140 }
  await hitRow.click({ position: hit })
  await expect(version).not.toHaveText(before)

  // 再次点击「新音符的排版锚点」：命中并被选中（若新增落到主旋律，则此处会再次新增而选不中）
  const trackAnchors = (await hitRow.getAttribute('data-track-anchors')) ?? ''
  const trk0Anchors = trackAnchors
    .split(';')
    .filter((item) => item.startsWith('trk_0,'))
    .map((item) => Number(item.split(',')[2]))
  expect(trk0Anchors.length).toBeGreaterThan(0)
  await hitRow.click({ position: { x: trk0Anchors[trk0Anchors.length - 1], y: hit.y } })
  await expect(page.getByTestId('staff-duration-select')).toBeEnabled()
  await expect(page.getByTestId('staff-duration-select')).toHaveValue('1')
  await expect(page.getByText('当前选择', { exact: true })).toBeVisible()

  // 删除 trk_1：需确认；确认后该轨道消失，主旋律保留
  const track1 = page.getByTestId('track-row-trk_1')
  await track1.getByRole('button', { name: '删除轨道' }).click()
  const dialog = page.getByTestId('delete-track-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await expect(page.getByTestId('track-row-trk_1')).toHaveCount(0)
  await expect(page.getByTestId('rename-melody')).toBeVisible()
  await expect(page.getByRole('button', { name: /主唱/ })).toBeVisible()
})

test('布局：面板显隐与重置、紧凑 Tab 切换', async ({ page }) => {
  await openMockDraft(page)

  // 面板显隐：隐藏谱面后再重置回默认预设
  await page.getByTestId('toggle-panel-score').click()
  await expect(page.getByTestId('toggle-panel-score')).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('workspace-reset-layout').click()
  await expect(page.getByTestId('toggle-panel-score')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('compose-toolbar')).toBeVisible()

  // 紧凑布局：窄视口下切 Tab，工具栏与走带仍常驻
  await page.setViewportSize({ width: 900, height: 800 })
  await expect(page.getByTestId('compose-compact')).toBeVisible()
  await expect(page.getByTestId('compose-toolbar')).toBeVisible()
  await page.getByTestId('compact-tab-tracks').click()
  await expect(page.getByRole('list', { name: '轨道' })).toBeVisible()
  await page.getByTestId('compact-tab-timeline').click()
  await expect(page.getByTestId('audio-timeline-panel')).toBeVisible()
  await expect(page.getByTestId('compose-transport-bar')).toBeVisible()
})

test('布局：关闭多个面板后逐个重开仍保持默认比例，最后一个面板不可关闭', async ({ page }) => {
  await openMockDraft(page)
  const scoreHeight = () =>
    page.evaluate(() => {
      const score = document.querySelector('section[aria-label="谱面"]') as HTMLElement | null
      return score?.getBoundingClientRect().height ?? 0
    })
  const baseline = await scoreHeight()
  expect(baseline).toBeGreaterThan(100)

  // 只留谱面：依次关闭其余面板
  for (const key of ['tracks', 'inspector', 'timeline', 'tasks']) {
    await page.getByTestId(`toggle-panel-${key}`).click()
    await expect(page.getByTestId(`toggle-panel-${key}`)).toHaveAttribute('aria-pressed', 'false')
  }

  // 只剩谱面时再点它自己的开关：给出提示且面板保留
  await page.getByTestId('toggle-panel-score').click()
  await expect(page.getByText('至少保留一个面板，避免工作区空白')).toBeVisible()
  await expect(page.getByTestId('toggle-panel-score')).toHaveAttribute('aria-pressed', 'true')

  // 逐个重开：布局按默认预设重建，谱面仍是主编辑区（不能被压到基线以下）
  for (const key of ['tracks', 'inspector', 'timeline', 'tasks']) {
    await page.getByTestId(`toggle-panel-${key}`).click()
    await expect(page.getByTestId(`toggle-panel-${key}`)).toHaveAttribute('aria-pressed', 'true')
  }
  expect(await scoreHeight()).toBeGreaterThanOrEqual(baseline * 0.9)
})

test('布局：旧版信封一次性重置并提示，新几何立即持久化', async ({ page }) => {
  await openMockDraft(page)
  // 触发一次布局保存（隐藏再恢复检查器）
  await page.getByTestId('toggle-panel-inspector').click()
  await page.getByTestId('toggle-panel-inspector').click()

  const key = 'vws.workspace.layout.v1'
  // 条件等待：布局信封落盘且为当前 schemaVersion（替代固定 1200ms 睡眠）
  const readVersion = () =>
    page.evaluate((storageKey) => {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return null
      try {
        return (JSON.parse(raw) as { schemaVersion?: number }).schemaVersion ?? null
      } catch {
        return null
      }
    }, key)
  await expect.poll(readVersion, { timeout: 10_000 }).toBe(2)

  const envelope = await page.evaluate((storageKey) => {
    const raw = localStorage.getItem(storageKey)
    return raw ? JSON.parse(raw) : null
  }, key)
  expect(envelope).not.toBeNull()
  expect(envelope.schemaVersion).toBe(2)
  envelope.schemaVersion = 1
  await page.evaluate(
    ({ storageKey, value }) => localStorage.setItem(storageKey, value),
    { storageKey: key, value: JSON.stringify(envelope) },
  )

  await page.reload()
  await expect(page.getByText('布局预设已更新，已恢复默认布局（旧自定义比例不再保留）')).toBeVisible()
  await expect(page.getByTestId('toggle-panel-inspector')).toHaveAttribute('aria-pressed', 'true')
  // 条件等待：迁移后新几何写回（替代固定 800ms 睡眠）
  await expect.poll(readVersion, { timeout: 10_000 }).toBe(2)
})

test('面板标签 × 关到最后一个时会兜底恢复并提示', async ({ page }) => {
  await openMockDraft(page)
  const closeByTab = async (title: string) => {
    const tab = page.locator('.dv-default-tab').filter({ hasText: title }).first()
    await tab.locator('.dv-default-tab-action').click()
  }

  for (const title of ['轨道', '谱面', '检查器', '音频时间线']) {
    await closeByTab(title)
  }
  await expect(page.getByTestId('toggle-panel-tasks')).toHaveAttribute('aria-pressed', 'true')

  // 最后一个面板经标签 × 关闭：兜底恢复并提示，工作区不会空白
  await closeByTab('任务')
  await expect(page.getByText('至少保留一个面板，避免工作区空白')).toBeVisible()
  await expect(page.getByTestId('toggle-panel-tasks')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('workspace-dockview')).toBeVisible()
})
