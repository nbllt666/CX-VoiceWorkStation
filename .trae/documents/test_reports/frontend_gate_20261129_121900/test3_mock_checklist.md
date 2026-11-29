# Test3 · Mock 回归清单（P-4 后复跑）

- 执行时间：2026-11-29 12:21（Asia/Shanghai）
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 注入；vitest 默认 Mock）
- 与上一轮（`frontend_gate_20261129_114500`）的差异：新增 #56 Mock 命令语义对齐（undo/redo 空栈、新编辑清 redo、submit 失败/成功、未知命令）、新增 `real-contract.spec.ts`（默认 skip）、`App.tsx` 关页保护上移。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 8 页 Tab 进入 | 无真实网络 | `e2e/shell.spec.ts` | PASS |
| 2 | 作曲工作区 | 总谱/轨道/时间线/任务面板 | `e2e/workspace.spec.ts:3` | PASS |
| 3 | 谱面编辑闭环 | Mock 草稿版本 v1→v7（#56 后撤销/重做命中栈 version+1，两处断言由 v4/v5 更新为 v6/v7） | `e2e/compose-editing.spec.ts:10` | PASS |
| 4 | 简谱点选/插入 | 刷新后保持 | `e2e/compose-jianpu.spec.ts:8` | PASS |
| 5 | 走带/光标/键盘 | Space 播放、停止回循环起点 | `e2e/compose-workspace.spec.ts:23` | PASS |
| 6 | 布局面板 | 显隐/重置/紧凑 Tab/兜底 | `e2e/compose-workspace.spec.ts:125/146/175/206` | PASS |
| 7 | 草稿导出（P0-2） | Mock 二进制 MIDI/MusicXML，不触真实网络 | `src/tests/exportsDownload.test.ts` | PASS |
| 8 | Mock 命令语义（#56） | 空栈 undo/redo = success 且 version 不增；新编辑清 redo；submit 失败 → SUBMIT_FAILED；未知命令 → COMMAND_UNKNOWN | `src/tests/mockCommandSemantics.test.ts`（5 例） | PASS |
| 9 | 时间线工程保存/撤销/切工程 | 单飞保存、撤销栈、脏态确认 | `src/tests/timelineProject.test.ts`、`timelineEditor.test.tsx` | PASS |
| 10 | 录音兜底 | `onerror`/超时四路结算 | `src/tests/timelineRecorder.test.ts` | PASS |
| 11 | 错误边界 | 子组件抛错 → 回退 UI | `src/tests/errorBoundary.test.tsx` | PASS |
| 12 | 关页保护（F14） | 壳层订阅 `dirty` → `beforeunload` 生效（不再依赖时间线面板挂载） | `src/tests/app.test.tsx` + `App.tsx` 实现 | PASS |
| 13 | 真实后端契约冒烟（#55） | `real-contract.spec.ts` 默认 skip；显式 `VW_REAL_E2E=1` 时 5 条断言（本次由执行者实跑真后端通过，见 P-4 变更文档） | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip（已建入口） |
