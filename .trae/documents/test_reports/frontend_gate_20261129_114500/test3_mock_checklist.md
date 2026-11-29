# Test3 · Mock 回归清单（P-3 前端改动）

- 执行时间：2026-11-29 11:58（Asia/Shanghai）
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 全局注入；vitest 默认 Mock）
- 判定口径：每条链路都必须有「可定位的用例或被显式标为不覆盖」，不允许「看起来能用」。

| # | 链路 | Mock 行为验证点 | 证据（用例） | 结论 |
|---|------|-----------------|--------------|------|
| 1 | 8 页 Tab 进入 | 无真实网络，页面均可渲染 | `e2e/shell.spec.ts`（24 E2E 之一） | PASS |
| 2 | 作曲工作区 | 总谱/轨道/时间线/任务面板均渲染 | `e2e/workspace.spec.ts:3` | PASS |
| 3 | 谱面编辑闭环 | 点击选中 → 改时值 → 改歌词 → 撤销/重做 → Delete（Mock 草稿版本 v1→v5） | `e2e/compose-editing.spec.ts:10` | PASS |
| 4 | 简谱点选/插入 | 点音符头即选中，刷新后保持 | `e2e/compose-jianpu.spec.ts:8` | PASS |
| 5 | 走带/光标/键盘 | Space 播放、停止回循环起点 | `e2e/compose-workspace.spec.ts:23` | PASS |
| 6 | 布局面板 | 显隐、重置、紧凑 Tab、最后面板兜底 | `e2e/compose-workspace.spec.ts:125/146/175/206` | PASS |
| 7 | 草稿导出（P0-2 残余） | Mock 二进制分支返回 MIDI（MThd 魔数）/MusicXML（`score-partwise`），无真实 fetch | `src/tests/exportsDownload.test.ts`（新增 Mock 导出用例） | PASS |
| 8 | Mock 未覆盖路径 | 未知路径返回 404（不再静默成功或挂起） | `src/tests/exportsDownload.test.ts` + `api/mock/handler.ts` 的 `MockHttpError(404)` | PASS |
| 9 | 时间线工程保存/撤销/切工程 | 单飞保存、撤销栈、脏态确认（store 层纯逻辑，Mock 数据） | `src/tests/timelineProject.test.ts`、`timelineEditor.test.tsx` | PASS |
| 10 | 录音兜底 | `onerror`/超时四路结算（jsdom 注入 MediaRecorder 替身） | `src/tests/timelineRecorder.test.ts` | PASS |
| 11 | 错误边界 | 子组件抛错 → 回退 UI 而非白屏 | `src/tests/errorBoundary.test.tsx`（4 例） | PASS |
| 12 | 快捷键输入框屏蔽 | 输入框内 `Ctrl+1..8` 不切页 | `src/tests/*`（globalShortcuts 用例） | PASS |
| 13 | 真实后端契约冒烟 | **不覆盖**（需 `VITE_MOCK=0` + 运行中后端；属复核项 #55，登记入 P-4） | — | 未覆盖（已登记） |

## 与 Test1/Test2 的边界说明

- Test1（`test1_streamlit.log`）：本仓无 Streamlit；该文件承载 **vitest 单测**原文（44 文件 / 299 用例）。
- Test2（`test2_playwright.log`）：Playwright E2E 全量原文（24 passed）。
- Test3（本文件）：Mock 回归清单，与 Test2 覆盖部分重叠但逐条独立核对 Mock 语义（尤其 #7/#8/#13）。
