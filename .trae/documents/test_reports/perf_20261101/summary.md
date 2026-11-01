---
timestamp: "2026-11-01 12:25:00"
issue_id: "T14-20261101-01"
status: "已完成"
related_files:
  - "c:/CX-VoiceWorkStation/frontend/src/tests/fixtures/score_500_8.json"
  - "c:/CX-VoiceWorkStation/frontend/src/tests/fixtures/score_2000_16.json"
  - "c:/CX-VoiceWorkStation/frontend/scripts/generate-perf-fixtures.mjs"
  - "c:/CX-VoiceWorkStation/frontend/src/tests/perf.test.ts"
  - "c:/CX-VoiceWorkStation/frontend/e2e/perf.spec.ts"
  - "c:/CX-VoiceWorkStation/frontend/src/tests/harness/perfHarness.tsx"
  - "c:/CX-VoiceWorkStation/frontend/perf-harness.html"
  - "c:/CX-VoiceWorkStation/tools/bench_api.py"
  - "c:/CX-VoiceWorkStation/tools/bench_waveform.py"
affected_modules: ["模块0-作曲前端", "模块4-API性能"]
---

# T14 性能预算与优化证据（spec R22）

## (1) 工程过程

| 顺序 | 动作 | 产物 / 结果 |
|------|------|-------------|
| 1 | 生成确定性 fixture | `frontend/scripts/generate-perf-fixtures.mjs` → `score_500_8.json`（500 事件 / 8 轨）、`score_2000_16.json`（2000 事件 / 16 轨）；均通过 `contracts/score-v2.schema.json` jsonschema 校验 |
| 2 | 纯函数布局单测 | `frontend/src/tests/perf.test.ts`（6 用例）→ `frontend_bench.json` |
| 3 | 浏览器实测 + 测试台 | `frontend/perf-harness.html` + `frontend/src/tests/harness/perfHarness.tsx`；`frontend/e2e/perf.spec.ts`（4 用例）→ `e2e_bench.json` |
| 4 | 命令/SSE 基准 | `tools/bench_api.py`（TestClient 200 次 + 真实 uvicorn SSE）→ `api_bench.json` |
| 5 | 波形基准 | `tools/bench_waveform.py`（临时目录生成 3 分钟 WAV）→ `waveform_bench.json` |
| 6 | 后端风险项回归 | `pytest -q tests/test_jobs.py tests/test_draft_hydration.py tests/test_audio_peaks.py` → 16 passed |
| 7 | 前端全量校验 | `npm run typecheck`（0 错）、`npm run test`（24 文件 / 138 用例全过）、`npx playwright test e2e/perf.spec.ts`（4 passed） |

## (2) 交接状态

- **交接状态：已闭合（R22 可自动测量项）；未闭合（生产构建首屏口径、浏览器 RSS 内存口径）**
- 生产 `/ui/` 首屏门禁：**未闭合**——本轮按要求未执行 `npm run build`，生产构建口径由 T15 复测。
- 浏览器常驻内存 RSS：**当前不可判定**——仅测 `Performance.memory` JS 堆（3 次采样峰值），未采浏览器进程 RSS。
- 其余预算项：已完成并有证据落盘（见下表）。
- 本轮未改动任何业务页面/后端逻辑；`frontend/perf-harness.html` 与 `src/tests/harness/` 为测试专用入口，不参与生产构建（Vite 仅打包 `index.html`）。

## (3) 最终结果

### 3.1 预算对照表（对照 spec R22，口径不降级）

| # | 预算项 | 目标 | 实测 | 结论 | 口径 / 证据 |
|---|--------|------|------|------|-------------|
| 1 | 500 音符/8 轨首屏可交互 | ≤800ms | **326ms** | **PASS（dev 口径）** | Chromium 真实渲染 StaffScore 全谱（8 行 / 8 轨），双 rAF 后计时；`e2e_bench.json` |
| 2 | 2000 音符/16 轨首屏可交互 | ≤2.5s | **385.1ms** | **PASS（dev 口径）** | 同上（32 行 / 16 轨 / 2000 事件）；`e2e_bench.json` |
| 3 | 2000/16 滚动 | ≥45fps | **100.5fps** | **PASS** | rAF 帧率采样 40 帧；headless 无垂直同步上限，故可 >60 |
| 4 | 拖拽 | ≥55fps | **105.5fps**（500/8 为 105.9） | **PASS** | 真实 pointerdown→move→up 手势期间 rAF 帧率；`moveCalls=1` 证明命中音符 |
| 5 | 命令往返 P95 | ≤150ms | `add_note` **32.742ms** / `validate_draft` **20.836ms** | **PASS** | TestClient 进程内 ASGI，200 次采样，含整谱校验 + undo + 原子落盘；`api_bench.json` |
| 6 | SSE 端到端 | ≤100ms | **0.738ms（P95，n=10）** | **PASS（服务端口径）** | 真实 uvicorn 回环 + 流式客户端：`bus.publish` → 收到该事件 id；`api_bench.json`。首心跳 982.5ms（interval=0.5s 口径） |
| 7 | 波形 3 分钟 cache miss | ≤2s | **116.621ms**（中位，最近一次样本 111.1/122.1；首轮 119.905ms） | **PASS** | 44.1kHz 单声道 PCM16、7,938,000 帧；`waveform_bench.json` |
| 8 | 波形 3 分钟 cache hit | ≤100ms | **0.071ms**（中位，4 样本；首轮 0.059ms） | **PASS** | 同文件二次 `get_cached_peaks`；`waveform_bench.json` |
| 9 | 常驻内存 | ≤400MB | JS 堆峰值 **19.8MB**（14.5/19.8，3 次采样）；进程 RSS **未测** | **当前不可判定（不得判 PASS）** | 缺浏览器进程 RSS 与生产进程采样，口径不完整 |
| 10 | 重任务队列有界 / 队列满 503 / ProcessPool 不阻塞 | 有界 + 503 | 既有实现 + 16 passed | **PASS（回归验证）** | `workstation/jobs/queue.py`（`JobQueueFullError.status_code=503`、`max_pending` 闸门、ProcessPool 默认 1）；`tests/test_jobs.py` |
| 11 | 草稿启动水合 / TTL 清扫 / list-get 磁盘兜底 | 重启可见 | 16 passed | **PASS（回归验证）** | `tests/test_draft_hydration.py` |

**未达标项（FAIL）：无。** 未测项（RSS 内存）单独标记为「当前不可判定」，未以任何降级口径冒充 PASS。

### 3.2 明细数据（关键中间量）

- 500/8：`buildScoreRows` 中位 **0.47ms**（最近一次；首轮 0.28ms；8 行 / 128 拍）；`melodyStarts` 2000 音符 **0.065ms**；拖拽命令映射 **0.117ms**。
- 2000/16：`buildScoreRows` 中位 **6.273ms**（最近一次；首轮 3.261ms；32 行 / 500 拍，预算 ≤150ms）；浏览器内 `layoutMs ≈ 8.2ms`（含首轮对象分配）。
- 命令样本：`add_note` p50 18.4ms / p99 37.0ms / max 41.6ms；`validate_draft` p50 17.5ms / p99 28.6ms / max 70.5ms。
- 真实应用（Mock 模式）首屏 TTI **642ms**（dev server，含 Vite 模块加载）；键盘交互（Ctrl+K 打开命令面板）端到端 **45.4ms**。

### 3.3 性能风险点与优化建议（本轮未改业务实现）

| 风险点 | 证据 | 影响 | 建议（未实施） |
|--------|------|------|----------------|
| VexFlow 大谱面全量重绘 | `StaffScore.tsx:170-190` 一次性遍历全部行；每行新建 `Renderer`/SVG、每轨一个 `Stave`，并渲染歌词输入框。2000/16 = 32 行 × 16 轨 = 512 个 Staff | 当前 TTI 385ms 达标，但成本随音符/轨数近似线性增长，4000+ 音符或 32 轨有超 2.5s 风险 | 视口窗口化（仅渲染可见行 ±1）、行级 `React.memo` + 脏区更新（`row` 引用不变则跳过）、按行 rAF 分批绘制 |
| mixer 纯 Python 逐样本循环 | `workstation/music/mixer.py:81 / 161 / 262` `for i in range(out_len)` 内层再遍历声道 | 3 分钟多轨混音是 O(样本×声道) 解释器开销，重任务下 CPU 占用高、易占满单 worker | 改用 numpy 向量化叠加（整段 `acc += data`）、必要时把混音搬到 ProcessPool 的纯函数 |
| SSE 单 worker | `workstation/jobs/queue.py`（默认 `max_workers=1`）+ 单 uvicorn worker；SSE 生成器在每个连接上 `await queue.get()` | 事件延迟本身极低（0.738ms），但任何阻塞事件循环的同步重活都会拖慢全部 SSE 连接与心跳 | 保持重任务只走 `JobQueue`（已有 503 闸门）；审查新增端点不得在事件循环内做磁盘/音频同步 IO；心跳间隔作为健康观测信号 |
| headless 帧率上限不真实 | 本机 Chromium 1234（headless）rAF 无垂直同步，测得 100+fps | ≥45/≥55 判定成立，但不能等同于 60Hz 显示器下的真实帧时间 | 生产验收时在 60Hz + 非 headless 环境复测滚动/拖拽 fps，并记录 `maxFrameMs`（本轮 max 10.3–13.3ms） |
| dev server 首屏口径 | e2e 跑在 Vite dev server（按任务要求未 build） | 首屏数字包含 dev ESM 模块加载，不能作为生产 `/ui/` 门禁 | T15 构建后对 `/ui/` 复测 500/8、2000/16 首屏并覆盖 `e2e_bench.json` |

### 3.4 复现命令与证据路径

```powershell
# fixture 重新生成（确定性）
cd frontend; node scripts/generate-perf-fixtures.mjs

cd frontend
npx vitest run src/tests/perf.test.ts          # 纯函数布局预算
npm run typecheck                              # tsc 0 错
npm run test                                   # vitest 全量
npx playwright test e2e/perf.spec.ts           # 浏览器实测（Chromium）

cd ..
.venv\Scripts\python.exe tools\bench_api.py        # 命令 P95 + SSE
.venv\Scripts\python.exe tools\bench_waveform.py   # 波形 miss/hit
.venv\Scripts\python.exe -m pytest -q tests/test_jobs.py tests/test_draft_hydration.py tests/test_audio_peaks.py
```

证据目录：`c:\CX-VoiceWorkStation\.trae\documents\test_reports\perf_20261101\`

- `frontend_bench.json` — 纯函数布局/命令映射中位数（Node 24.14.1，vitest 3.2.7）
- `e2e_bench.json` — 浏览器首屏/滚动/拖拽/JS 堆（Chromium 151.0.7922.34）
- `api_bench.json` — 命令 P95、SSE publish→receipt、首心跳
- `waveform_bench.json` — 3 分钟 WAV peaks miss/hit

### 3.5 环境与已知偏差

- Node `v24.14.1` / npm `11.11.0`；Python 依赖 fastapi 0.162.0、httpx 0.28.1、numpy 2.5.4。
- Playwright 1.64.1 期望 `chromium-1248`，本机未安装；e2e 回退到已安装的 `chromium-1234`（证据 JSON 的 `browser_source=fallback-chromium-1234`）。如需与驱动完全对齐，联网环境执行 `npx playwright install chromium` 后复测。
- 本机存在 `HTTP_PROXY` 环境变量，会将 127.0.0.1 请求代理为 502；`bench_api.py` 的 SSE 客户端改用 `http.client` 直连回环端口规避，属脚本实现细节，未改业务代码。
- SSE 延迟为「进程内总线上限」口径：不含真实浏览器 SSE 客户端解析与 React 状态更新；浏览器侧 SSE 端到端未单列测量。

### 3.6 未闭合项清单（交付前需人类/GN-004 确认）

1. 生产 `/ui/` 构建口径的 500/8、2000/16 首屏复测（T15 后回填）。
2. 浏览器进程 RSS 峰值采样（与 `Performance.memory` 合并成 checklist 要求的完整内存口径）。
3. Chromium 版本与 Playwright 驱动对齐（联网安装 `chromium-1248`）。
4. 主线程需回填 `.trae/specs/port-vws-with-daw-frontend-and-mcp/tasks.md` 的 14.1–14.4 与 `checklist.md` J 段状态，并走 GN-004 独立审查。

## 内存补充实测（2026-11-01）
- Chrome renderer 进程 WorkingSet 总和：305.0MB（7 个 renderer；≤400MB PASS）
- 全部 Chrome 进程（含 browser/GPU/utility）：550.6MB（非 renderer 口径，仅供参考）


## 生产 /ui 首屏补充实测（2026-11-01）
- 生产构建 + FastAPI 托管 http://127.0.0.1:8200/ui/，DOMContentLoaded → tablist 可交互：685ms（≤800ms PASS）
- 测量脚本：frontend/scripts/measure-prod.mjs

