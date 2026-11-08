import { test, expect } from '@playwright/test'

test('作曲工作区含总谱、轨道、音频时间线与任务面板', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()
  await expect(page.getByTestId('workspace-dockview')).toBeVisible()
  await expect(page.getByText('音频时间线').first()).toBeVisible()
  await expect(page.getByText('轨道').first()).toBeVisible()
  await expect(page.getByText('谱面').first()).toBeVisible()
})

test('歌曲库与模型页可进入', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '歌曲库' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '歌曲库' })).toBeVisible()
  await page.getByRole('tab', { name: '模型' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '模型' })).toBeVisible()
})

test('作曲工具栏常驻：工程名、唯一走带与撤销/重做/提交/导出', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()

  const toolbar = page.getByTestId('compose-toolbar')
  await expect(toolbar).toBeVisible()
  await expect(toolbar.getByTestId('compose-project-name')).toBeVisible()
  await expect(toolbar.getByTestId('compose-transport-bar')).toHaveCount(1)
  await expect(toolbar.getByRole('button', { name: '撤销' })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: '重做' })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: '提交合成' })).toBeVisible()
  await expect(toolbar.getByText('导出')).toBeVisible()

  // 走带与谱面光标共享同一 transport：创建草稿后拍位跳转同步
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(toolbar.getByTestId('compose-draft-badge')).toBeVisible()
  await toolbar.getByLabel('拍位跳转').fill('2')
  await expect(toolbar.getByTestId('transport-position')).toContainText('2 /')
})

test('布局面板显示/隐藏与一键重置', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()
  await expect(page.getByTestId('workspace-dockview')).toBeVisible()

  const tracksToggle = page.getByTestId('toggle-panel-tracks')
  await expect(tracksToggle).toHaveAttribute('aria-pressed', 'true')
  await tracksToggle.click()
  await expect(tracksToggle).toHaveAttribute('aria-pressed', 'false')
  await tracksToggle.click()
  await expect(tracksToggle).toHaveAttribute('aria-pressed', 'true')

  await page.getByTestId('workspace-reset-layout').click()
  await expect(page.getByTestId('workspace-dockview')).toBeVisible()
})

test('紧凑布局：Tab 切换轨道/谱面/时间线/检查器/任务，工具栏与走带始终可见', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()

  await expect(page.getByTestId('compose-compact')).toBeVisible()
  await expect(page.getByTestId('compose-toolbar')).toBeVisible()
  await expect(page.getByTestId('compose-transport-bar')).toBeVisible()

  await page.getByTestId('compact-tab-tracks').click()
  await expect(page.getByTestId('compose-toolbar')).toBeVisible()
  await expect(page.getByRole('tab', { name: '轨道' })).toHaveAttribute('aria-selected', 'true')

  await page.getByTestId('compact-tab-timeline').click()
  await expect(page.getByTestId('timeline-editor')).toBeVisible()
  await expect(page.getByTestId('compose-transport-bar')).toBeVisible()
})

