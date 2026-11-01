import { test, expect } from '@playwright/test'

test('T8/T9 页面在 Mock 模式可进入并完成关键只读/交互动作', async ({ page }) => {
  await page.goto('/')

  // 翻唱：画像列表加载 + 分析按钮存在
  await page.getByRole('tab', { name: '翻唱' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '翻唱' })).toBeVisible()
  await expect(page.getByText('mock-voice-a')).toBeVisible()
  await expect(page.getByRole('button', { name: '音域分析' })).toBeVisible()

  // 合唱：分离未就绪时禁用提交并展示 503 指引
  await page.getByRole('tab', { name: '合唱' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '双人合唱' })).toBeVisible()
  await expect(page.getByRole('button', { name: '提交合唱任务' })).toBeDisabled()
  await expect(page.getByText('分离引擎未就绪')).toBeVisible()

  // 协议：注册状态 + 手动调用 + 记录
  await page.getByRole('tab', { name: '协议' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '协议控制台' })).toBeVisible()
  await expect(page.getByText('cxfc-voice-workstation')).toBeVisible()
  await page.getByRole('button', { name: '执行调用' }).click()
  await expect(page.getByText('调用成功').first()).toBeVisible()

  // 设置：运行信息（host/port、单 worker）
  await page.getByRole('tab', { name: '设置' }).click()
  await expect(page.getByRole('heading', { level: 1, name: '设置' })).toBeVisible()
  await expect(page.getByText('127.0.0.1', { exact: true })).toBeVisible()
  await expect(page.getByText('单 worker', { exact: true })).toBeVisible()
})
