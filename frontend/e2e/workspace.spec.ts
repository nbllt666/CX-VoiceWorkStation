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
