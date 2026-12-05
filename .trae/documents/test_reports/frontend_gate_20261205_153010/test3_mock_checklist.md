# Test3 · Mock 回归清单（2026-12-05 · 跨行音符 / 行宽对齐 / 分组 / 拖动落点 / 极小拍号）

- 执行时间：2026-12-05 15:35
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 固定注入）；真实后端冒烟仍为 opt-in（`VW_REAL_E2E=1`）
- 本轮改动：`positionMelody` 按行切分跨行长音符（`continuesFromPrev/Next` + 行首行尾延音弧）；`staffBeatsPerRow` 行宽对齐整小节；`compoundGroupOffsets` 复拍子分组虚线；`handlePointerUp` 落点带校验；`beatsPerMeasure` 下限 0.25。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 跨行长音符（数据层） | D4（第 4 拍起 6 拍）在第 0 行切 4 拍标续出、第 1 行续 2 拍标续入；下标不分裂 | `composeMusic.test.ts` | PASS |
| 2 | 跨行长音符（五线谱） | 行尾 `staff-tie-out-0-1`、下行行首 `staff-tie-in-1-1`；续段不重复歌词输入 | `staffScore.test.tsx` | PASS |
| 3 | 跨行长音符（简谱） | `data-continues-next` / `data-continues-from-prev` 分段标记；歌词只一份 | `jianpuScore.test.tsx` | PASS |
| 4 | 行宽整小节对齐 | 3/4 默认 15 拍/行（`data-row-beats`），4/4 仍 16 | `staffScore.test.tsx`、`composeMusic.test.ts` | PASS |
| 5 | 复拍子分组线 | 6/8 每小节一条 1.5 拍分组虚线；4/4 无线 | `jianpuScore.test.tsx`、`composeMusic.test.ts` | PASS |
| 6 | 拖动落点带校验 | 拖到和弦留白区取消（不发 `move_note`）；带内拖动不受影响 | `staffScore.test.tsx` | PASS |
| 7 | 极小拍号 | `1/8 = 0.5`、`3/16 = 0.75` 不再被抬到 1 拍 | `composeMusic.test.ts` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

> 后端补充证据（不属 Test3 Mock 条目）：`tests/test_cxfc_plugin.py` 周期清扫「多轮执行 / 取消后停止 / 单轮异常不终止」2 例。

## 已知边界

- 延音线为行首/行尾小弧标记（跨 SVG 容器无法用 VexFlow `StaveTie` 直连），不是贯穿两行的完整弧。
- 行宽对齐只影响默认值；显式传 `beatsPerRow` 的调用方（测试、特殊视图）保持原语义。
- 分组线只画复拍子（分母 8 且分子为 3 的倍数），简单拍号不画。
- 真实 demucs 取消仍未实跑（引擎未安装）。
