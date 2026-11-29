# Test3 · Mock 回归清单（P-5 批次 2 后）

- 执行时间：2026-11-29 13:31
- Mock 开关：`VITE_MOCK=1`；真实后端冒烟仍为 opt-in
- 本轮新增：音频工程 `revision`/`If-Match`/412 冲突三态裁决、任务中心后端列表补拉、`voice_refs` 音频类别（A/B 试听）。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 8 页 Tab / 作曲工作区 / 简谱 / 走带 / 布局 | 无真实网络渲染与交互 | `e2e/shell|workspace|compose-*` | PASS |
| 2 | 谱面编辑闭环 | v1→v7 | `e2e/compose-editing.spec.ts` | PASS |
| 3 | 草稿导出 / MP3 可用性 | 二进制与 ffmpeg 判据 | `exportsDownload.test.ts` | PASS |
| 4 | 时间线保存与冲突（#63） | PUT 带 `If-Match`；412 → dirty 保留、三态裁决 | `timelineProject.test.ts`、`timelineEditor.test.tsx` | PASS |
| 5 | 任务中心补拉（14#A-2） | 挂载拉 `/api/music/tasks`；本地运行中任务不被覆盖 | `taskCenter.test.tsx`（反证 3 例变红） | PASS |
| 6 | A/B 试听（14#C-1 残余） | `voice_refs` 绝对路径 → `/api/audio-files/voice_refs/ab/<job>/A.wav` | `voiceLibrary.test.tsx` | PASS |
| 7 | Mock 命令语义 / SSE 解析 / 时间线录音 / 错误边界 / 关页保护 | 与契约一致 | `mockCommandSemantics`、`sseEvents`、`timelineRecorder`、`errorBoundary`、`app` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

## 已知边界

- Mock 模式未覆盖 `/api/music/tasks`（handler 不在本轮可改范围）→ 任务中心在 Mock 下走静默降级，列表为空但不报错；真实后端已由 pytest 覆盖。
- 未做实机双浏览器并发保存与真实 A/B 播放（需两引擎就绪）。
