import { test, expect } from '@playwright/test'

/**
 * 谱面编辑闭环（Mock 模式）：
 * 新建草稿（预置带音符）→ 选中音符 → 改时值 → 改歌词 → 撤销 → 重做 → 删除。
 *
 * 说明：VexFlow 内部坐标拖动不稳定，这里改用谱面行命中区 + 可访问控件/键盘完成，
 * 保留撤销/重做/删除三个必验动作。
 *
 * 版本口径：撤销/重做命中栈时与后端 `_cmd_undo`/`_cmd_redo` 一致 `version+1`
 * （契约 x-notes 只对「空栈」声明 version 不增），因此本用例的期望版本按
 * v1 建稿 → 改时值 v2 → 改歌词 v3 → 撤销 v4 → 重做 v5 → 删除 v6 → set_bpm v7 推算。
 */
test('谱面编辑闭环：选中→时值→歌词→撤销→重做→删除', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '作曲' }).click()
  await expect(page.getByTestId('workspace-dockview')).toBeVisible()

  // Mock 预置草稿带 7 个旋律音符，避免依赖真实合成
  await page.getByRole('button', { name: '新建草稿' }).first().click()
  await expect(page.getByTestId('compose-draft-badge')).toBeVisible()

  const version = page.getByTestId('compose-version')
  await expect(version).toContainText('v1')

  // 点击第 0 行第 1 个音符的排版锚点选中它（命中按 VexFlow 实际 x，而不是线性拍位）
  const hit = page.getByTestId('staff-row-hit-0')
  await expect(hit).toBeVisible()
  const anchors = (await hit.getAttribute('data-melody-anchors')) ?? ''
  const firstX = Number(anchors.split(',')[0]?.split(':')[1] ?? 96)
  await hit.click({ position: { x: firstX, y: 60 } })

  const duration = page.getByTestId('staff-duration-select')
  await expect(duration).toBeEnabled()
  await expect(duration).toHaveValue('1')

  // 改时值：1 拍 → 1/8（0.5 拍），以服务端快照为准
  await duration.selectOption('0.5')
  await expect(duration).toHaveValue('0.5')
  await expect(version).toContainText('v2')

  // 改歌词：失焦提交 set_lyric
  const lyric0 = page.getByLabel('第 0 个音符歌词')
  await expect(lyric0).toHaveValue('星')
  await lyric0.fill('改')
  await lyric0.blur()
  await expect(lyric0).toHaveValue('改')
  await expect(version).toContainText('v3')

  // 撤销：回到改歌词前（时值保留 0.5，歌词恢复“星”）
  // 时间线新增了「撤销时间线操作」按钮，这里必须限定到作曲工具栏，避免命中两个撤销
  const toolbar = page.getByTestId('compose-toolbar')
  await toolbar.getByRole('button', { name: '撤销' }).click()
  await expect(page.getByLabel('第 0 个音符歌词')).toHaveValue('星')
  await expect(page.getByTestId('staff-duration-select')).toHaveValue('0.5')

  // 重做：恢复“改”
  await toolbar.getByRole('button', { name: '重做' }).click()
  await expect(page.getByLabel('第 0 个音符歌词')).toHaveValue('改')

  // 删除：Delete 快捷键删除选中音符，原第 1 个音符顶到 index 0
  await page.keyboard.press('Delete')
  await expect(page.getByLabel('第 0 个音符歌词')).toHaveValue('夜')
  await expect(page.getByTestId('staff-duration-select')).toBeDisabled()
  await expect(version).toContainText('v6')

  // 走带 BPM 写回草稿：命令 set_bpm 成功 → 版本 +1，谱面标题 BPM 同步
  const bpmInput = page.getByLabel('BPM')
  await expect(bpmInput).toHaveValue('96')
  await bpmInput.fill('90')
  await bpmInput.blur()
  await expect(version).toContainText('v7')
  await expect(page.getByTestId('workspace-dockview')).toContainText('BPM 90')

  // 和弦 chip 在真实浏览器可点击（命中层不再遮挡）：新增和弦 → 点击 → 选中态
  await page.getByLabel('和弦名').fill('C')
  await page.getByRole('button', { name: '添加' }).click()
  const chordChip = page.getByRole('button', { name: '和弦 C（序号 0）' })
  await expect(chordChip).toBeVisible()
  await expect(chordChip).toHaveAttribute('aria-pressed', 'false')
  await chordChip.click()
  await expect(chordChip).toHaveAttribute('aria-pressed', 'true')
  await expect(version).toContainText('v8')
})
