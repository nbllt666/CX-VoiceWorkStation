# Test3 · Mock 回归清单（2026-12-05 · 批次 6 最终态 · 含 GN-004 F1/F2 修正）

- 执行时间：2026-12-05 15:56
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 固定注入）；真实后端冒烟仍为 opt-in（`VW_REAL_E2E=1`）
- 本清单对应 GN-004 批次 6 审查后修正：落点校验只拦跨轨（同轨越界仍可改音高）、伴奏轨事件同口径切段、周期用例轮询等待。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 跨行长音符（数据层） | 主旋律 D4（第 4 拍起 6 拍）切为「本行 4 拍续出 + 下行 2 拍续入」；下标不分裂 | `composeMusic.test.ts` | PASS |
| 2 | 跨行长音符（五线谱） | 行尾 `staff-tie-out-0-1`、下行行首 `staff-tie-in-1-1`；续段不重复歌词/和弦 | `staffScore.test.tsx` | PASS |
| 3 | 跨行长音符（简谱） | `data-continues-next` / `data-continues-from-prev`；歌词只一份 | `jianpuScore.test.tsx` | PASS |
| 4 | 跨行长和弦（伴奏轨） | 跨行事件同样切段，下行出现续段（不溢出） | `composeMusic.test.ts` | PASS |
| 5 | 行宽整小节对齐 | 3/4 默认 15 拍/行（`data-row-beats`），4/4 仍 16 | `staffScore.test.tsx`、`composeMusic.test.ts` | PASS |
| 6 | 复拍子分组线 | 6/8 每小节一条 1.5 拍分组虚线；4/4 无线 | `jianpuScore.test.tsx`、`composeMusic.test.ts` | PASS |
| 7 | 拖动落点 | 跨轨落点取消；同轨越界（谱表上缘音符上移 20px）仍提交 `move_note` 且改音高 | `staffScore.test.tsx` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

> 后端补充证据：`tests/test_cxfc_plugin.py` 周期清扫「多轮 / 取消后停止 / 单轮异常不终止」2 例（轮询等待）。

## 已知边界

- 延音线为行首/行尾小弧，不是贯穿两行的完整弧；整行单 tickable 时弧与符头可能分离。
- 简谱在 `1/16` 等极小拍号下行数放大，无行数护栏。
- 末行 `row.beats` 仍取 `max(1, end-start)`，不足 1 拍时与实际区间不一致。
- 视觉行为（延音弧/分组线/行宽）无 Playwright 断言，仅 jsdom。
- 真实 demucs 取消仍未实跑（引擎未安装）。
