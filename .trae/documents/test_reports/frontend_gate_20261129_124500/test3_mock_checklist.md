# Test3 · Mock 回归清单（P-5 后最终态）

- 执行时间：2026-11-29 12:43（Asia/Shanghai）
- Mock 开关：`VITE_MOCK=1`；默认门禁不含真实后端（见第 14 行）
- 与上一轮差异：新增 14#A-1 MP3 可用性推导、14#C-1 绝对路径→站内音频代理、14#E-1 合唱 404 终态与退避、09#P1-2 在线安装二次确认、10#5 SSE 用例补齐（1→8）、10#7 E2E 去固定等待。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 8 页 Tab 进入 | 无真实网络 | `e2e/shell.spec.ts` | PASS |
| 2 | 作曲工作区 | 总谱/轨道/时间线/任务面板 | `e2e/workspace.spec.ts:3` | PASS |
| 3 | 谱面编辑闭环 | Mock 草稿 v1→v7（撤销/重做命中栈 version+1） | `e2e/compose-editing.spec.ts:10` | PASS |
| 4 | 简谱点选/插入 | 刷新后保持 | `e2e/compose-jianpu.spec.ts:8` | PASS |
| 5 | 走带/布局 | Space 播放、面板显隐/重置/紧凑 Tab（10#7 改条件等待） | `e2e/compose-workspace.spec.ts`（6 项） | PASS |
| 6 | 草稿导出 | Mock 二进制 MIDI/MusicXML | `src/tests/exportsDownload.test.ts` | PASS |
| 7 | MP3 可用性（14#A-1） | `external_paths.ffmpeg_path.exists` → MP3 按钮；缺字段 → 不显示；仍兼容 `audio.mp3` | `src/tests/exportsDownload.test.ts`（+3 例） | PASS |
| 8 | A/B 试听路径（14#C-1） | Windows 绝对路径 → `/api/audio-files/<category>/…`；不命中 → null 不伪造 | `src/tests/*`（+3 例） | PASS |
| 9 | 合唱轮询（14#E-1） | 404 → 停止轮询 + 可读提示 + 重试；无数据退避 2→4→8→16→20s、上限 6 次 | `src/tests/duetPage.test.tsx` | PASS |
| 10 | 在线安装确认（09#P1-2） | 点击 → 行内确认（写明联网下载依赖与权重）→ 确认后才发请求 | `src/tests/modelsInstall.test.tsx`（+4 例） | PASS |
| 11 | Mock 命令语义（#56） | 空栈 undo/redo、清 redo、submit 失败/成功、未知命令 | `src/tests/mockCommandSemantics.test.ts` | PASS |
| 12 | 时间线/录音/错误边界/关页保护 | 单飞保存、撤销栈、四路录音结算、回退 UI、壳层 beforeunload | `timelineProject/timelineRecorder/errorBoundary/app` 测试 | PASS |
| 13 | SSE 解析（10#5） | 三通道解析、无 type 兜底、非法 JSON 丢弃、onerror/关闭/禁用降级 | `src/tests/sseEvents.test.ts`（8 例） | PASS |
| 14 | 真实后端契约冒烟（#55） | 默认 skip；`VW_REAL_E2E=1` 时 5 条断言 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip（入口已建） |

## 证据边界

- Test2 的 5 skipped 全部来自 `real-contract.spec.ts`（opt-in），不是失败。
- 本轮未覆盖：真实浏览器视觉（附点/降号/简谱附点）、读屏行为、真实音频听感、真实 `MediaRecorder.onerror`。
