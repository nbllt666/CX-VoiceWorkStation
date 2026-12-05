# Test3 · Mock 回归清单（2026-12-05 · 拍号分母 + 和弦留白区）

- 执行时间：2026-12-05 07:54
- Mock 开关：`VITE_MOCK=1`（Playwright `webServer.env` 固定注入）；真实后端冒烟仍为 opt-in（`VW_REAL_E2E=1`）
- 本轮改动：①`beatsPerMeasure()` 按 `n*4/d` 换算并供简谱分行使用（6/8 → 3 拍）；②`buildScoreRows` 尊重显式 `beatsPerRow`（不再用 4 拍下限兜底）；③`bandAtY` 主旋律只按「谱表 ± 加线」命中，和弦 chip 留白不再插入音符。

| # | 链路 | Mock 行为验证点 | 证据 | 结论 |
|---|------|-----------------|------|------|
| 1 | 简谱 6/8 分行 | 6 拍旋律按每行 3 拍分 2 行，下标 3 落在第 2 行 | `jianpuScore.test.tsx` | PASS |
| 2 | 拍号换算纯函数 | 4/4=4、3/4=3、2/4=2、6/8=3、2/2=4、12/8=6；非法回退 4、异常夹取 | `composeMusic.test.ts` | PASS |
| 3 | 五线谱和弦留白区 | 点击顶部 chip 条不插入/不选中 | `staffScore.test.tsx` | PASS |
| 4 | 纵向命中带 | 谱表±加线内 = melody；顶部/底部留白 = null；伴奏轨整块命中 | `staffLayout.test.ts` | PASS |
| 5 | 谱面编辑闭环（E2E） | 选中→时值→歌词→撤销→重做→删除 | `e2e/compose-editing.spec.ts` | PASS |
| 6 | 简谱视图（E2E） | 数字可选中、空白可插入、刷新保持视图 | `e2e/compose-jianpu.spec.ts` | PASS |
| 7 | 作曲工作区布局（E2E） | 走带/轨道联动/面板显隐与重置 | `e2e/compose-workspace.spec.ts` | PASS |
| 8 | 真实后端契约冒烟（#55） | 默认 skip，`VW_REAL_E2E=1` 才跑 | `e2e/real-contract.spec.ts`（本轮 5 skipped） | 默认 skip |

## 已知边界

- 复合拍号（6/8、9/8）只影响简谱分行；五线谱仍用固定 `beatsPerRow`（既有设计取舍，05 报告已认定）。
- 跨行长音符（tie/切分）未在本轮处理，仍按起始行归属（P2 余项）。
- 未做像素级视觉比对，以单测 + E2E 可操作性为准。
