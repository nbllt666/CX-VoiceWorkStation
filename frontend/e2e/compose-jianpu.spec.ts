import { test, expect } from '@playwright/test'

/**
 * 谱面点选与简谱视图（Mock 模式）：
 * 1) 点击音符图形位置即选中，不新增音符（版本号不变）
 * 2) 切到简谱后数字可选中、空白可插入，刷新后保持简谱视图
 */
test('点音符头即选中；简谱可选中/插入并在刷新后保持', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible()
  const version = page.getByTestId('compose-version')
  await expect(version).toContainText('v1')

  const hit = page.getByTestId('staff-row-hit-0')
  const anchors = (await hit.getAttribute('data-melody-anchors')) ?? ''
  const firstX = Number(anchors.split(',')[0]?.split(':')[1] ?? 96)
  expect(firstX).toBeGreaterThan(60)

  await hit.click({ position: { x: firstX, y: 60 } })
  await expect(page.getByTestId('staff-duration-select')).toBeEnabled()
  // 选中不应触发 add_note：版本号保持 v1
  await expect(version).toContainText('v1')

  // 切简谱
  await page.getByTestId('score-view-jianpu').click()
  await expect(page.getByTestId('jianpu-row-0')).toBeVisible()
  await expect(page.getByTestId('jianpu-note-0')).toBeVisible()

  // 点数字选中
  await page.getByTestId('jianpu-note-1').click()
  await expect(page.getByTestId('staff-duration-select')).toBeEnabled()

  // 点行内末尾空白插入
  const row = page.getByTestId('jianpu-row-0')
  const box = await row.boundingBox()
  expect(box).not.toBeNull()
  if (box) {
    await page.mouse.click(box.x + box.width - 18, box.y + 52)
  }
  await expect(version).toContainText('v2')

  // 刷新后视图选择仍保留（Mock 无草稿恢复，新建草稿验证渲染为简谱）
  await page.reload()
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('jianpu-row-0')).toBeVisible()
})
