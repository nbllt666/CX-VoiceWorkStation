# Test3 · Mock 回归清单（2026-12-05 · F5/F6/05#10）

- 执行时间：2026-12-05 07:05
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 固定注入）；真实后端冒烟仍为 opt-in（`VW_REAL_E2E=1`）
- 本轮改动：①后端草稿 TTL 清扫覆盖磁盘草稿 + 30 分钟周期任务（F5）；②分离任务取消子进程用例（F6，生产代码零改动）；③谱面双视图选中/锚点口径统一（05#10，纯重构）

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 五线谱选中与高亮 | 选中 melody/伴奏轨后覆盖层只落在对应轨同下标音符 | `selectionParity.test.tsx`（8 例，含轨维度反证） | PASS |
| 2 | 简谱选中与插入 | `aria-pressed` 与五线谱同一 `Selection` 指向同一音符；空选中无高亮 | `selectionParity.test.tsx`、`jianpuScore.test.tsx` | PASS |
| 3 | 谱面编辑闭环（E2E） | 选中→时值→歌词→撤销→重做→删除 | `e2e/compose-editing.spec.ts` | PASS |
| 4 | 简谱视图切换与刷新保持（E2E） | 切简谱后数字可选中/插入，刷新保持视图 | `e2e/compose-jianpu.spec.ts` | PASS |
| 5 | 拖动语义 | 水平拖动只改拍位、纵向按音级差改音高（两视图同口径） | `staffScore.test.tsx`、`jianpuScore.test.tsx` | PASS |
| 6 | 草稿过期通知（前端） | `expired` 提示只消费一次 | `draftExpiredNotice.test.tsx` | PASS |
| 7 | 错误边界 / 关页保护 / SSE 解析 | Mock 路径与契约一致 | `errorBoundary.test.tsx`、`app.test.tsx`、`sseEvents.test.ts` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

> 后端补充证据（不属 Test3 Mock 条目，单独列出）：`tests/test_draft_registry.py::TestDiskSweep` 8 例（磁盘清理/双删/TOCTOU）、`tests/test_vocal_separator.py` 取消 2 例、`tests/test_cxfc_plugin.py` lifespan 任务断言 1 例。

## 已知边界

- 真实 demucs 子进程取消仍未实跑（本机 `engines/demucs` 与权重未安装），用例以假子进程验证 `terminate` 调用链。
- 草稿周期清扫的 30 分钟节奏未做长跑观测；用例覆盖单轮清扫语义与启动/关闭接线。
- 关闭时若恰在 `asyncio.to_thread` 内，工作线程不可取消（已登记为未闭合项）。
