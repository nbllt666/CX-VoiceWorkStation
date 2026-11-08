import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test('Mock 模式下 8 页 Tab 可进入，Compose 工作区渲染', async ({ page }) => {
  await page.goto('/')

  await expect(page.getByRole('tablist')).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(8)
  await expect(page.getByTestId('mock-badge')).toBeVisible()

  for (const label of ['翻唱', '合唱', '音色库', '歌曲库', '模型', '协议', '设置', '作曲']) {
    await page.getByRole('tab', { name: label }).click()
    if (label === '作曲') {
      await expect(page.getByTestId('workspace-dockview')).toBeVisible()
    } else {
      await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible()
    }
  }
})

test('命令面板可通过 Ctrl+K 打开与 Esc 关闭', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('tablist')).toBeVisible()
  await page.keyboard.press('Control+K')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
})

test('应用壳无 critical 级 a11y 违规', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('tablist')).toBeVisible()

  const results = await new AxeBuilder({ page }).analyze()
  const critical = results.violations.filter((violation) => violation.impact === 'critical')
  expect(critical).toEqual([])
})
