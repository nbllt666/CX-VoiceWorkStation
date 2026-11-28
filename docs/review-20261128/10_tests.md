# 测试资产质量与覆盖盲区审查报告

- 审查范围：`tests/**`（46 个 test_*.py + live_server.py + fixtures）、`frontend/src/tests/**`（39 个用例文件 + setup + fixtures + harness）、`frontend/e2e/*.spec.ts` 与 `*.probe.ts`、`frontend/playwright*.config.ts`、`desktop/e2e/desktop.spec.ts`、`desktop/playwright.config.ts`
- 审查性质：只读。除本报告外未修改任何源码/测试；仅执行只读的 collect/list 命令
- 审查日期：2026-11-28

---

## 一、结论摘要

1. **整体质量高于同规模项目的常见水位**：后端 782 个用例零收集错误、零 import 错误；契约类测试（`test_protocol_contract.py`、`test_enginepack.py`、`test_audio_uploads.py`、`test_svc_install_api.py`）达到"可自动执行契约"的要求，断言落到字段级/字节级/事件序列级，而非状态码级。
2. **最大的系统性风险不是"缺测试"，而是"前端全部跑在 Mock 上"**：`frontend/src/tests/setup.ts:6` 与 `frontend/playwright.config.ts:40` 把 `VITE_MOCK=1` 设为全局默认，前端 226 个单测 + 21 个 E2E 全部只验证 Mock 适配层；而 Mock 的命令语义与后端存在实证偏差（undo/redo 的 version 语义、submit_draft 的 status）。这类偏差不会被任何现有前端用例发现，属结构性假绿。
3. **高危路径的空白集中在"运行期状态机"**：SSE 客户端断连回收、草稿并发写、更新器（updater）全链、真实后端 E2E 四类无自动化回归。其中 updater 有完整的手写脚本 `desktop/scripts/test-updater.js`（含签名/回滚/差分），但**不在 pytest / vitest / playwright 任何一个门禁内**，靠人工 `npm run test:updater`。
4. **测试隔离总体合格但有 3 处实证泄漏点**：desktop E2E 会改写仓库根 `config.json`（best-effort 恢复）；`test_cxfc_plugin.py` 不清空 `draft_registry._REGISTRY`；tests/ 无 `conftest.py`，46 个文件各自重复 sys.path 注入与同构 fixture。
5. **跳过项克制且诚实**：全仓 pytest 仅 4 处 `pytest.skip`，均有可读 reason（见 §五），E2E 2 处 `test.skip`（Chromium 未就绪 / 无桌面会话），无 `xfail`、无 `.only`、无 `todo`。

严重度统计：**P0 = 0，P1 = 10，P2 = 12，P3 = 5**（共 27 条，明细见 §二）。

---

## 二、问题清单

> 说明：`file:line` 均为当前工作树行号；"证据"列为可直接复核的代码/命令输出。

### P1（高：会造成假绿或长期无回归）

| # | 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|--------|-----------|------|------|----------|
| 1 | P1 | `frontend/src/tests/setup.ts:6-8`；`frontend/playwright.config.ts:39-41` | 前端单测与 E2E 全局强制 `VITE_MOCK=1`，226 个 vitest 用例 + 21 个 E2E 全部只走 Mock 适配层，真实后端契约（错误码、字段形状、命令语义）不在任何前端门禁内 | `vi.stubEnv('VITE_MOCK','1')`；`webServer.env: { VITE_MOCK: '1' }`；vitest include 无任何非 Mock 配置 | 增一条 `VITE_MOCK=0` 的少量"契约冒烟"用例组（每个端点 1 例，跑 `TestClient`/真后端 CI job）；或把 `probe-user-flow*.probe.ts` 提为可选门禁 job |
| 2 | P1 | `frontend/src/api/mock/handler.ts:319-320` vs `workstation/music/draft_registry.py:926,949` | **Mock 与后端 undo/redo 的 version 语义不一致**：Mock 把 undo/redo 归入 `isRead`，version 不增；后端 `_cmd_undo/_cmd_redo` 明确 `state["version"] += 1`。前端若依赖 version 做乐观并发/过期响应判断（`useComposerCommands` 的 `shouldAcceptVersion`），在 Mock 下永远看不到该类冲突 | Mock：`const isRead = command === 'get_draft' || 'validate_draft' || 'undo' || 'redo'`；后端：`_cmd_undo` → `state["version"] += 1`；后端用例 `tests/test_draft_registry.py:632` 断言 `r_undo["version"] == 2`（undo 也 +1） | Mock 与后端对齐（undo/redo 计为编辑、version+1、changed_paths=["$"]），并补 1 例 Mock 侧版本递增断言；同时加"Mock↔后端语义对照"清单测试 |
| 3 | P1 | `frontend/src/api/mock/handler.ts:411-425` vs `tests/test_draft_registry.py:938-945` | `submit_draft` Mock 返回 `status:"running"` 并立即 seed 任务；后端返回 `status:"pending"`（用例显式断言 `status == "pending"` 且 version 不增）。前端对提交后的状态文案/轮询起点在 Mock 与真实后端之间不一致 | Mock：`result = { task_id, song_id, status: 'running' }`；后端用例：`assert r["result"]["status"] == "pending"` | Mock 改为 `pending`；补"提交后首次轮询前 UI 不显示运行中"的用例 |
| 4 | P1 | `workstation/events/sse.py:96-97`；`tests/test_events_sse.py`（全文） | SSE 断连回收逻辑（`finally: bus.unsubscribe(token)`）**无任何用例覆盖**。客户端断开后订阅者是否回收、`subscriber_count` 是否归零、重复断连是否幂等，均无回归保护 | `sse.py:96-97` 实现存在；`test_events_sse.py` 仅覆盖 replay/heartbeat/resync/disabled，无 `client.stream` 中途退出后断言 `bus.subscriber_count == 0` 的用例 | 新增用例：真实 uvicorn 下建立流 → 主动关闭 → 断言 `bus.subscriber_count == 0`；再补"200 次连/断不泄漏"循环断言 |
| 5 | P1 | `frontend/src/tests/sseEvents.test.ts:44-64` | 前端 SSE 只有 **1 个** 用例，仅测 `task.updated` 回调 + close。未覆盖：`onerror`/断线重连、`resync` 事件处理、heartbeat 忽略、`data` 非 JSON 时的容错、重复 close 幂等、`enabled:false` 不建连 | 文件总长 64 行，单个 `it(...)` | 至少补 5 例（error→重连、resync→触发整表刷新、坏 JSON 不抛、enabled:false、重复 close） |
| 6 | P1 | `workstation/music/draft_registry.py:306-324`；`tests/test_draft_registry.py`（全文） | 草稿并发写无测试且实现无锁。原子落盘用 `tempfile + os.replace`（单次写安全），但"两请求同时编辑同一 draft"下的读-改-写竞态无任何用例；现有 `X-Draft-Version` 409 只是客户端声明式校验（`tests/test_music_api.py:618`） | `draft_registry.py` 无 `Lock/RLock`（grep 无命中，仅注释"原子落盘"）；用例仅覆盖版本声明冲突 | 明确"单 worker 串行"前提并在文档/断言中钉住；若坚持无锁，补 1 例用 `asyncio.gather` 双命令验证最终一致或显式冲突 |
| 7 | P1 | `frontend/e2e/compose-workspace.spec.ts:180,198,209` | E2E 使用固定 `waitForTimeout(1200/800)` 与 dockview 内部 CSS 类 `.dv-default-tab`、`.dv-default-tab-action` 定位，属典型 flaky + 脆弱选择器 | `await page.waitForTimeout(1200)`；`page.locator('.dv-default-tab')` | 改为 `expect.poll`/`toPass` 等条件等待；为面板标签加 `data-testid`，不使用第三方内部类名 |
| 8 | P1 | `frontend/e2e/perf.spec.ts:194-195,218,94-97` | 性能门禁以实时 fps（滚动 ≥45、拖拽 ≥55）为硬断言，对机器负载极敏感；且用例向仓库 `.trae/documents/test_reports/perf_<date>/e2e_bench.json` 写文件（测试有副作用） | `expect(scroll.fps).toBeGreaterThanOrEqual(BUDGET.scrollFps)`；`writeEvidence()` → `mkdirSync(REPORT_DIR)` | fps 类断言改为"记录 + 阈值告警"或提升容差并在 CI 固定 CPU 配额；证据落盘改为 `process.env.CI ? tmpdir : repo` |
| 9 | P1 | `desktop/e2e/desktop.spec.ts:98-108,115,134-146` | desktop E2E 启动前备份并**改写仓库根 `config.json`**（`restoreRepoConfig`），恢复走 `afterAll` + try/catch 吞异常。测试崩溃或进程被 kill 时仓库真实配置被留改，会污染后续 pytest 与本地环境 | `const REPO_CONFIG = path.join(PROJECT_ROOT,'config.json')`；`restoreRepoConfig` 内 `catch (_error) {}`；注释自述"可能写入仓库根 config.json" | 改为文件系统级隔离（临时 projectRoot 或 `CXO_VWS_CONFIG` 指向 tmp），禁止触碰仓库根 config.json |
| 10 | P1 | `desktop/scripts/test-updater.js`（全文件）；`desktop/package.json:15` | 更新器（签名校验/SHA256/回滚/差分 blockmap）这一"不可逆高危路径"只由手写脚本覆盖：自定义 `check()`、`process.exit(failures===0?0:1)`，**不在 pytest / vitest / playwright 任一门禁内**，CI 若只跑三者则零回归 | `"test:updater": "node scripts/test-updater.js"`；脚本 639 行、`check()` 自定义断言（`test-updater.js:39`） | 把该脚本挂进门禁（CI job / `package.json test` 串联），或迁移为 vitest 用例；同时在报告/README 标注"未在默认门禁内" |

### P2（中：隔离/耦合/可维护性）

| # | 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|--------|-----------|------|------|----------|
| 11 | P2 | `tests/`（无 `conftest.py`） | 仓库 `tests/` 下**没有 conftest.py**，46 个文件各自 `sys.path.insert(0, _PROJECT_DIR)` 并各自定义同构 fixture（隔离 songs_dir / svc / drafts_dir）。共享装置无法复用，全局单例（settings / job queue / event bus / mcp server / install manager）重置靠每个文件自觉 | `pyproject.toml` `[tool.pytest.ini_options] testpaths/pythonpath` 存在但无 top-level conftest；`tests/test_song_pipeline.py:31-33`、`tests/test_music_api.py:107-135` 等重复样板 | 新增 `tests/conftest.py`：统一 settings 隔离、`reset_event_bus/reset_job_queue/reset_server` 自动重置、tmp 根路径 fixture；保留文件内专属 fixture |
| 12 | P2 | `tests/test_cxfc_plugin.py:67-93` | 该文件 fixture 只 monkeypatch 草稿**目录**，未 `draft_registry._REGISTRY.clear()`；草稿在进程级注册表跨用例累积，且其他文件依赖"自己清空"，用例顺序变化即可能互相影响 | 全仓 `_REGISTRY.clear` 命中的文件不含 `test_cxfc_plugin.py`（脚本比对结果：仅该文件用草稿但无注册表重置） | fixture 内加 `_REGISTRY.clear()`（yield 前后各一次），与 `test_music_api.py:126,135` 对齐 |
| 13 | P2 | `tests/test_draft_registry.py:757,766,842,857,661,675` | 多处断言直接读私有实现 `dr._REGISTRY[did]["version"|"score"|"redo_stack"]`，把内部结构固化为期望；重构内部存储即大面积红，且无法区分"契约变了"与"实现变了" | `assert dr._REGISTRY[did]["version"] == 1` 等 | 优先通过 `get_draft()`/`list_drafts()` 公共面断言；确需窥探时集中到 1 个 `_state()` helper 并注释 |
| 14 | P2 | `tests/test_draft_registry.py:646`；`workstation/music/draft_registry.py:922,945` | **空操作仍报 `changed_paths=["$"]`**（undo/redo 空栈），用例把该行为固化为期望。`changed_paths` 语义为"发生变更的路径"，空栈实际未变，前端若据此判断"是否需重绘/是否需刷新缓存"会误判 | 实现：`return _ok(state, ["$"], None)  # 空栈空操作`；用例：`assert r["changed_paths"] == ["$"]` | 空操作返回 `changed_paths=[]`（与 `noop` 分支一致），同步改用例；这是"把可疑实现固化成契约"的典型样本 |
| 15 | P2 | `pyproject.toml:24-26`（`[tool.pytest.ini_options]`） | 未设置 `asyncio_mode` / `asyncio_default_fixture_loop_scope`，collect 时稳定抛 `PytestDeprecationWarning`（pytest-asyncio 未来默认 scope 变更） | 命令输出见 §四：`PytestDeprecationWarning: The configuration option "asyncio_default_fixture_loop_scope" is unset.` | 显式写入 `asyncio_mode = "strict"` 与 `asyncio_default_fixture_loop_scope = "function"` |
| 16 | P2 | `tests/test_projects.py:34`；对比 `tests/test_exports.py:230-232` | `FFMPEG` 硬编码 `<repo>/tools/ffmpeg/bin/ffmpeg.exe` 且**无存在性守卫**；mixdown / webm 转换用例在缺 ffmpeg 的机器上直接失败（而非 skip）。同一仓库内 exports 用例却有 `ffmpeg_available()` + skip 守卫，策略不一致 | `FFMPEG = str(Path(_PROJECT_DIR)/"tools"/"ffmpeg"/"bin"/"ffmpeg.exe")`，无 `skipif` | 统一加 `pytest.mark.skipif(not Path(FFMPEG).exists(), reason=...)`；或走 config `audio_edit.ffmpeg_path` 解析 |
| 17 | P2 | `tests/test_projects.py:333` | 环境相关 skip 掩盖潜在回归：`libopus` 不可用时 `webm→wav` 转换用例整体跳过，且无替代用例覆盖"转换失败时的错误分支" | `pytest.skip(f"ffmpeg libopus 不可用: ...")` | 增加"ffmpeg 缺失/编码器缺失 → 4xx 可读错误"的失败分支用例，保证降级路径仍有覆盖 |
| 18 | P2 | `frontend/src/tests/draftLibrary.test.tsx:43,45,46`；`topBar.test.tsx:15`；`compose-editing.spec.ts:11` | 前端断言大量绑定中文文案（`'2 个草稿'`、`'星夜'`、`'暂无草稿'`、Tab 名 `'翻唱'|'作曲'`）。词条调整即红，且**英文态完全未被验证**（无 en-US 断言） | `expect(screen.getByText('暂无草稿')).toBeInTheDocument()` | 用 `data-testid` + `zh-CN/en-US` 词条常量做断言；补 1 组切英文后的关键文案用例 |
| 19 | P2 | `frontend/src/tests/modelsPage.test.tsx`、`settingsPage.test.tsx`、`protocolPage.test.tsx` | 存在"只断言渲染成功/元素存在"的浅层用例（全仓 226 个 `it` 中约 146 处为 `toBeInTheDocument/toBeTruthy/toBeDefined` 单点断言），对行为（请求参数、错误态、空态分支）覆盖不足 | `grep toBeTruthy()|toBeDefined()|toBeInTheDocument()` = 146；`it(` = 226 | 优先把浅层用例升级为"交互 → 断言请求/状态迁移"，或标注为 smoke 并在 CI 报告区分 |
| 20 | P2 | `tests/live_server.py:19-23` | `pick_free_port()` 采用 bind-then-close 取端口，`start()` 前存在 TOCTOU 竞争窗口（并行/被抢占 → 启动超时）。当前 `workers=1` 掩盖，若将来 `-n auto` 会偶发 | `sock.bind(("127.0.0.1",0)); return getsockname()[1]` 后另起 server | 支持外部注入端口 + 失败重试 N 次；或在文档固定 `pytest -p no:randomly -n0` |
| 21 | P2 | `desktop/e2e/desktop.spec.ts:17-25,71-80` | desktop E2E 把文本证据 append 到仓库 `.trae/documents/test_reports/desktop_e2e_extended_20261107.log`（固定旧日期名），测试运行会产生仓库脏改动 | `EVIDENCE_LOG = ... '.trae','documents','test_reports','desktop_e2e_extended_20261107.log'` | 证据路径参数化到 tmp/CI artifact，仓库只保留选定快照 |
| 22 | P2 | `desktop/e2e/desktop.spec.ts:720-733` | "托盘图标点击与右键菜单"用例整体 `test.skip`（无桌面交互会话），托盘交互零覆盖，且 skip 由人工维护的常量控制 | `test.skip(true, '...')`（第 722 行） | 记入"未实跑清单"并在报告/README 明示（当前仅在注释中）；能拆出的纯逻辑（菜单项构造）用单测覆盖 |

### P3（低：可读性/健壮性微瑕）

| # | 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|--------|-----------|------|------|----------|
| 23 | P3 | `tests/test_protocol_contract.py:93,116-119` | 契约测试只对 9 个实现函数做签名比对；4 个入口（`cxfc_list_tools`/`cxfc_list_skills`/`cxfc_call`/`handle_mcp_request`）只断言"声明存在"，不做签名一致性校验 → 入口签名漂移不会被发现 | `_DECLARED_ENTRY_POINTS` 仅用于 `assert name in declarations` | 对入口同样跑 `_actual_params` 比对（或明确写入"入口为薄委托不纳入比对"的理由） |
| 24 | P3 | `tests/test_enginepack.py`（全文）；`tools/build_enginepack.py:226-227` | 解包函数注释声明"拒绝路径穿越"，但**无用例验证**该拒绝分支（tar/zip slip）。篡改用例只覆盖哈希不符 | `def extract_archive(...): """...拒绝路径穿越。"""`；`test_enginepack.py` 无 `../` 条目构造 | 构造含 `../evil` 成员的包，断言 `extract_archive` 抛错且不落盘到父目录 |
| 25 | P3 | `tests/test_vocal_separator.py:43-64` | 假进程 `communicate()` `await asyncio.sleep(60)`；若被测超时逻辑退化则用例会挂 60s（当前依赖 `asyncio.wait_for` 取消）。失败反馈时间过长、且不显式验证"未被取消" | `await asyncio.sleep(60)` | 改为 `asyncio.Event().wait()` 并断言被取消；或缩短到 5s |
| 26 | P3 | `tests/test_draft_registry.py:989`；`tests/test_protocol_contract.py:154` | 命令数/工具数硬编码（22 / 18）。作为契约计数可接受，但与 `contracts/*.schema.json` 存在双份真相，契约升版时易漏改 | `assert len(...) == 22`、`assert len(tools) == 18` | 从契约文件读取计数（`command-protocol.schema.json` 的枚举长度），避免双写 |
| 27 | P3 | `tests/test_svc_registry.py:158-166`；`tests/test_events_sse.py:118-120` | 通过 monkeypatch 私有时间源 `registry._now`、重建全局总线来测 TTL/环形缓冲。手段合理但把"时间源可注入"的实现细节变成测试前提 | `monkeypatch.setattr(registry,"_now",lambda: fake_now[0])` | 保留，但在 docstring 注明"依赖 `_now` 注入点，重构需同步" |

---

## 三、覆盖盲区清单（按模块列"未测到的关键分支"）

### 3.1 后端 · 草稿命令总线（`workstation/music/draft_registry.py`）
- 已测：21→22 命令、错误码、undo/redo、TTL 清扫、原子落盘存在性、submit 桩、并发**不同**草稿未涉及。
- **未测**：
  - 并发写**同一** draft（读-改-写竞态、`os.replace` 竞争、无锁前提未声明）；
  - `_persist()` 抛 OSError（磁盘满/权限）时的回滚与错误码（仅测了"整谱校验失败"回滚：`test_draft_registry.py:846`）；
  - `sweep_expired_drafts` 与正在编辑的草稿并发（清扫删掉正在写的文件）；
  - 落盘 JSON 被外部截断/半写后 `load_draft` 的行为（`test_draft_hydration.py:124` 只测 corrupt JSON）；
  - `arrange_track` 真实 arranger（全部用 `mock.patch.object(dr, "_import_arranger")`）。

### 3.2 后端 · 事件流（`workstation/events/`）
- 已测：环形缓冲、replay、gap/resync、heartbeat、`enabled=false` 503、业务侧 emit。
- **未测**：客户端断连 → `unsubscribe` 回收（`sse.py:96`）；订阅者队列积压/慢消费者；非法 `Last-Event-ID`（`_last_event_id` 返回 None 分支，`sse.py:36-43`）；同一 `Last-Event-ID` 重复连接；bus 与 SSE 在进程退出时的清理。

### 3.3 后端 · 音频上传与文件服务（`workstation/api/audio_uploads.py`、`audio-files`）
- 已测：扩展名白名单、大小上限、空文件、路径穿越、未知大小流、取消清理、恰好上限原子发布（质量高）。
- **未测**：并发上传同名/同 uuid 冲突；上传中途磁盘满；`Content-Type` 与实际扩展名不符（伪装 exe 为 wav）；`audio-files` 的 symlink 逃逸（`test_voice_refs.py` 有 symlink 用例，audio-files 无）。

### 3.4 后端 · SVC 引擎安装 / enginepack
- 已测：子进程 mock、事件/日志上限、去重 task_id、签名 fail-closed、篡改检测、差分哈希、T3/CUDA 分层、staging 清理。
- **未测**：真实联网安装（已在 AGENTS 标注未实跑）；enginepack 解包路径穿越拒绝（`extract_archive` 的 "拒绝路径穿越" 无用例）；安装过程中**磁盘空间不足**；并发安装两个不同 engine（仅测同 engine 去重）；安装中途进程被 kill 后的 staging 残留回收。

### 3.5 后端 · 歌曲流水线 / 翻唱 / 合唱
- 已测：阶段序列、svc skipped、并发 3 任务隔离、worker>1 跳过归一化、断点任务映射 failed。
- **未测**：流水线中途 `CancelledError`（服务关闭）时 metadata 终态；`delete_song` 与正在合成的任务并发；duet 模型两侧同时失败的重试/回滚；混音超时真实触发。

### 3.6 前端 · 数据层（`frontend/src/api/`）
- 已测：`http.ts` 错误映射/超时/204/Mock 短路 6 例（`http.test.ts`，质量好）。
- **未测**：`events.ts` 断线重连与 resync（1 例）；`queries.ts` 缓存失效/轮询退避；`svc.ts` 安装轮询的 200 事件截断；各 `api/*.ts` 在 `VITE_MOCK=0` 下的真实请求形状。

### 3.7 前端 · 编辑器行为
- 已测：staffLayout/jianpu/timelineModel/playback 计划、composerCommands 的过期响应/409/10 错误码（`composerCommands.test.tsx`）。
- **未测**：本地预览 `Tone.PolySynth` 32 声部上限；`lastDraft` 恢复的竞态（StrictMode 双调用，`useRestoreLastDraft` 仅 `lastDraft.test.tsx` 的纯函数级用例）；成品试听 `HTMLAudioElement` 的播放失败/未就绪分支；i18n 英文态。

### 3.8 E2E（`frontend/e2e`、`desktop/e2e`）
- 已测：8 Tab 导航、a11y critical、命令面板、谱面编辑闭环、走带 BPM、布局版本迁移、性能预算、桌面壳状态机（READY/托盘/单实例/端口自愈/崩溃重启/熔断/日志诊断/冷启动 3s）。
- **未测（E2E 层）**：**删除草稿**（API 与 UI 皆无 E2E）、上传边界与错误提示、409 版本冲突的 UI 反馈、503（事件流关闭/引擎未就绪）降级、真实后端全链（仅 opt-in `.probe.ts`，需手工起服务）、英文语言切换、卸载 `--clean-data` 分支（AGENTS 已标注未授权）。

### 3.9 桌面更新器
- 已测（手写脚本）：签名正确/错误公钥/无公钥、SHA256 不符、失败回滚、手动回滚、通道过滤、差分 blockmap、差分 descriptor 篡改。
- **未测/未入门禁**：全链不在 CI 框架内；真实签名证书；下载中断续传；磁盘满；跨大版本 config 迁移的边界（仅测 1.0→2.0）。

---

## 四、可运行命令与 collect 结果

### 4.1 命令清单（从 `pyproject.toml` / `package.json` 读取）

| 域 | 命令 | 来源 |
|----|------|------|
| 后端单测 | `.\.venv\Scripts\python.exe -m pytest` | `pyproject.toml` `[tool.pytest.ini_options] testpaths=["tests"] pythonpath=["."]` |
| 后端子集 | `python -m pytest tests/test_draft_registry.py -q` | 同上 |
| 后端 collect | `python -m pytest --collect-only -q` | — |
| 前端单测 | `cd frontend && npm test`（= `vitest run`） | `frontend/package.json` scripts.test |
| 前端用例枚举 | `npx vitest list`（vitest 3 支持） | — |
| 前端 E2E | `cd frontend && npm run e2e`（= `playwright test`） | scripts.e2e |
| 前端探针（opt-in，不入默认收集） | `npx playwright test --config playwright.probe.config.ts` | `playwright.probe.config.ts:21` `testMatch=/probe-user-flow(-\d+)?\.probe\.ts/` |
| 桌面 E2E | `cd desktop && npm run test:e2e`（= `playwright test --config playwright.config.ts`） | `desktop/package.json` |
| 更新器测试（非框架门禁） | `cd desktop && npm run test:updater`（= `node scripts/test-updater.js`） | scripts.test:updater |
| 类型检查 | `cd frontend && npm run typecheck`（`tsc --noEmit`） | scripts.typecheck |
| 兜底校验 | `python tools/verify_migration.py` / `python tools/verify_offline.py --no-smoke` | AGENTS.md §十/§十一 引用 |

### 4.2 实测 collect 结果

```
$ .\.venv\Scripts\python.exe -m pytest --collect-only -q
782 tests collected in 6.53s
（exit code 0，无 import error，无 collection error）
```

```
$ npx vitest list | wc -l
226        # 39 个 *.test.ts(x) 文件，226 个 it()
```

```
$ npx tsc --noEmit（未执行，见 §六）
```

E2E 用例数（静态统计 `^test\(`）：`frontend/e2e` = 21（含 `perf.spec.ts` 5 个）；`desktop/e2e` = 11 个 `test(` + 2 个整例 `test.skip`。

### 4.3 收集期告警（唯一一条，重复出现）

```
C:\CX-VoiceWorkStation\.venv\Lib\site-packages\pytest_asyncio\plugin.py:300: PytestDeprecationWarning:
The configuration option "asyncio_default_fixture_loop_scope" is unset.
```

→ 对应问题 P2#15。

---

## 五、跳过/禁用测试清单（全量）

| # | file:line | 形式 | 原因 | 评价 |
|---|-----------|------|------|------|
| 1 | `tests/test_mcp_stdio.py:432-438` | `pytest.skip` | 环境已装官方 mcp SDK 时跳过"SDK 缺失降级"用例 | 合理，但意味着当前环境正在验证 fallback 路径，SDK 路径本身未被覆盖 |
| 2 | `tests/test_exports.py:221-232` | `pytest.skip` | `ffmpeg_available()` 为假时跳过 MP3 真实转码 | 合理（有 503 降级用例兜底） |
| 3 | `tests/test_projects.py:318-333` | `pytest.skip` | ffmpeg `libopus` 不可用，跳过 webm→wav 转换 | 合理但掩盖降级分支（见 P2#17） |
| 4 | `tests/test_accompaniment_mixer.py:296-305` | `@pytest.mark.skipif` | 无 `fluidsynth` 或无 `CXO_TEST_SOUNDFONT` 时跳过真实渲染 | 合理，且强依赖环境变量，实际常态跳过的概率高（真实渲染长期无回归） |
| 5 | `frontend/e2e/perf.spec.ts:220` | `test.skip(!BROWSER_READY)` | Playwright Chromium 未就绪 | 合理（不伪造数值） |
| 6 | `desktop/e2e/desktop.spec.ts:720-733` | `test.skip(true, ...)` | 无桌面交互会话，托盘点击/右键菜单无法验证 | 硬编码 skip（非条件），应登记"未实跑"清单 |

- 无 `xfail`、无 `.only`、无 `test.todo`/`it.todo`、无注释掉的用例（grep `skip|xfail|only|todo` 命中均为业务词 "skipped" 状态或上述 4 条）。

---

## 六、未覆盖部分（本次审查未做/不可判定）

1. **未执行完整测试套件**：按任务约束只运行 `pytest --collect-only` 与 `npx vitest list`，未跑 `pytest`/`vitest run`/`playwright test`。因此"是否全绿"、"是否存在仅在运行时才暴露的 flaky"属**当前不可判定**；本报告的 flaky 判断基于代码模式（固定 sleep、fps 门禁、端口 TOCTOU），非实测。
2. **未跑 `npm run typecheck` 与 `npm run build`**：前端类型错误与产物一致性不在本报告结论内。
3. **未执行 `desktop` 的 E2E 与 `test-updater.js`**：两者都会启动 Electron 子进程/占端口/写仓库文件，超出只读边界。
4. **未审计 `.trae/AC范式架构pipeline/tests/`**：该目录在 `.trae/` 下（工具链自测），不属本次"项目测试资产"范围，仅确认其 conftest 存在但未评估。
5. **未逐行审查全部 46 个后端测试文件**：重点文件（draft_registry / music_api / events_sse / mcp_http / mcp_stdio / contract_alignment / protocol_contract / audio_uploads / svc_install_api / enginepack / projects / jobs / vocal_separator / cxfc_plugin）为全文或大段阅读；`test_accompaniment.py`(SMF 字节级)、`test_arranger.py`、`test_duet_*`、`test_svc_seedvc.py`、`test_svc_yingmusic.py`、`test_voice_refs.py`、`test_voice_profile_store.py` 仅做结构与命名扫描（`^def test_`/类清单），其断言强度未逐条核验。
6. **覆盖率工具未接入**：仓库无 `pytest-cov` / `@vitest/coverage-v8` 配置，无法给出语句/分支覆盖率数字；本报告的"覆盖盲区"为**语义推导**（读实现找无对应用例的分支），非度量结果。
7. **`frontend/src/tests/fixtures/*.json`（204KB/52KB 乐谱）与 `perfHarness.tsx`** 未逐字段核验其与 `score-v2.schema.json` 的一致性（`test_score.py` 可能已有覆盖，未展开）。

---

## 七、建议的补齐优先级（供后续修复排期）

1. 先补 **P1#2/#3**（Mock↔后端语义对齐）——成本最低、收益最大，直接消除前端假绿根因。
2. 再补 **P1#4/#5**（SSE 断连 + 前端 SSE 容错），这是唯一"实现有、测试零"的运行期资源回收路径。
3. 把 **P1#10**（updater 脚本）挂进门禁，属"高危不可逆路径无自动回归"的合规缺口。
4. **P1#9/#8**（desktop 改仓库 config、perf 写仓库证据）与 **P2#11/#12**（conftest、注册表泄漏）一并做测试卫生整改。
5. **P1#6**（草稿并发）建议先以"显式声明单 worker 串行 + 一条并发一致性用例"收口，而非引入锁重构。
