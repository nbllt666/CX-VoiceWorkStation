# Test3 · Mock 回归清单（2026-12-05 · 拍号分母 + 留白区 + GN-004 F1/F2 修正 · 最终态）

- 执行时间：2026-12-05 08:12
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 固定注入）；真实后端冒烟仍为 opt-in（`VW_REAL_E2E=1`）
- 本清单对应 GN-004 批次 5 审查后修正：和弦 chip `z-20`（真实浏览器可点击）、简谱命中改用 `beatWidth`（6/8 短小节不再错位）、`isChordSelected` 双视图 aria-pressed。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 简谱 6/8 分行 | 6 拍旋律按每行 3 拍分 2 行，下标 3 落在第 2 行 | `jianpuScore.test.tsx` | PASS |
| 2 | 简谱 6/8 命中 | 行宽 360px（下限兜底）时点击仍按 64px/拍映射，落点 = 第 1 拍 | `jianpuScore.test.tsx`（反证：旧 ratio 口径得 0.75） | PASS |
| 3 | 拍号换算纯函数 | 4/4=4、3/4=3、2/4=2、6/8=3、2/2=4、12/8=6；非法回退 4、异常夹取 | `composeMusic.test.ts` | PASS |
| 4 | 五线谱和弦留白区 | 点击顶部 chip 条不插入/不选中 | `staffScore.test.tsx`（反证：恢复整块 band 变红） | PASS |
| 5 | 和弦 chip 真实可点（E2E） | 新增和弦 → 点击 chip → `aria-pressed=true`、版本 v8 | `e2e/compose-editing.spec.ts`（反证：去掉 z-20 → click 被拦截） | PASS |
| 6 | 和弦选中双视图一致 | 同一 `Selection` 下两视图 chip 均 `aria-pressed=true` | `selectionParity.test.tsx` | PASS |
| 7 | 谱面编辑闭环 / 简谱视图 / 布局（E2E） | 选中→时值→歌词→撤销→重做→删除；简谱选中/插入；面板显隐 | `e2e/compose-editing.spec.ts`、`compose-jianpu.spec.ts`、`compose-workspace.spec.ts` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

## 已知边界

- 复合拍号只影响简谱分行；五线谱仍固定 `beatsPerRow`（既有设计取舍）。
- 跨行长音符（tie/切分）未处理，仍按起始行归属（P2 余项，已登记）。
- 拖动落点未做 `bandAtY` 判定（F3，已登记；插入/选中已收敛）。
- `beatsPerMeasure` 下限 1 使 1/8、3/16 等极小拍号小节线错位（F5，已登记）。
- 未做像素级视觉比对。
