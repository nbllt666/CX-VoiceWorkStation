import { test, expect } from '@playwright/test'

test('翻唱页可切换引擎并展示未就绪原因/安装提示', async ({ page }) => {
  await page.goto('/#/cover')
  await expect(page.getByRole('heading', { level: 1, name: '翻唱' })).toBeVisible()

  const engineSelect = page.getByLabel('SVC 引擎')
  await expect(engineSelect).toBeVisible()

  // 未就绪引擎：徽标 + 原因 + 可复制安装提示
  await expect(page.getByTestId('engine-badge-yingmusic')).toContainText('未就绪')
  await expect(page.getByText(/引擎目录缺失/)).toBeVisible()
  await expect(
    page.getByText('python tools/install_svc_engine.py --engine yingmusic'),
  ).toBeVisible()

  // 上传源音频后切换零样本引擎：出现音色卡选择器，未选音色时推理禁用
  await page.getByLabel('选择音频文件').setInputFiles({
    name: 'voice.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.from('mock-audio'),
  })
  await expect(page.getByText('data/input/mock_audio.wav')).toBeVisible()

  await engineSelect.selectOption('seedvc')
  await expect(page.getByLabel('音色卡 / 参考音频')).toBeVisible()
  await expect(page.getByRole('button', { name: 'SVC 推理' })).toBeDisabled()
  await expect(page.getByText('零样本引擎需要选择音色卡或临时上传参考音频')).toBeVisible()

  await page.getByLabel('音色卡 / 参考音频').selectOption('vr_mock_a')
  await expect(page.getByRole('button', { name: 'SVC 推理' })).toBeEnabled({ timeout: 5_000 })
})

test('音色库列表、试听、A/B 与导入导出入口', async ({ page }) => {
  await page.goto('/#/voices')
  await expect(page.getByRole('heading', { level: 1, name: '音色库' })).toBeVisible()

  await expect(page.getByText('清亮女声')).toBeVisible()
  await expect(page.getByText('质量 86')).toBeVisible()
  await expect(page.getByTestId('voice-preview-vr_mock_a')).toHaveAttribute(
    'src',
    '/api/voice-refs/vr_mock_a/preview',
  )

  // 导入/导出入口
  await expect(page.getByLabel('音色卡导入包')).toHaveCount(1)
  await expect(page.getByRole('link', { name: '导出' }).first()).toHaveAttribute(
    'href',
    '/api/voice-refs/vr_mock_a/export',
  )

  // A/B 面板
  await page.getByRole('button', { name: '对《清亮女声》做 A/B 试听' }).click()
  await expect(page.getByRole('button', { name: '运行 A/B' })).toBeVisible()
  await expect(page.getByLabel('A 路引擎')).toBeVisible()
  await expect(page.getByLabel('B 路引擎')).toBeVisible()
})

test('模型页按引擎分区并展示最近诊断', async ({ page }) => {
  await page.goto('/#/models')
  await expect(page.getByRole('heading', { level: 1, name: '模型' })).toBeVisible()

  await expect(page.getByText('So-VITS-SVC').first()).toBeVisible()
  await expect(page.getByText('Seed-VC').first()).toBeVisible()
  await expect(page.getByText('YingMusic-SVC').first()).toBeVisible()
  await expect(page.getByTestId('models-ready-yingmusic')).toContainText('未就绪')
  await expect(page.getByText(/SVC_INFER_FAILED/)).toBeVisible()
  await expect(page.getByText('参考音色')).toBeVisible()
})
