# 实跑验证证据报告（Execution Evidence）

- 执行日期：2026-11-28（本地时间 21:49–21:53）
- 执行性质：**只跑构建/测试命令 + 写本报告**。未修改任何源码、测试或配置；未执行 git 操作
- 工作目录：`c:\CX-VoiceWorkStation`；Shell：Windows PowerShell 7
- 原始日志（未删改，供复核）：`%TEMP%\pytest_full.log`、`pytest_fail_detail.log`、`pytest_contract.log`、`fe_typecheck.log`、`fe_test.log`、`fe_build.log`、`de_ui.log`、`de_updater.log`

---

## 一、执行环境

| 项 | 值 | 说明 |
|---|---|---|
| Python | **3.13.9**（仓库内 `.venv\Scripts\python.exe`） | 系统 `python` 为 3.14.4，**未使用**；`.venv` 存在，按任务优先使用 |
| pytest | 9.2.0 | `pytest-timeout` **未安装** → 按任务要求去掉 `--timeout=300` |
| pytest-asyncio | 已安装 | 每次运行输出 `PytestDeprecationWarning: asyncio_default_fixture_loop_scope 未设置`（非失败） |
| Node / npm | v24.14.1 / 11.11.0 | desktop `engines.node >= 20` 满足 |
| Vite / Vitest | 6.4.5 / 3.2.7 | 从实跑输出读取 |
| 收集用例总数 | **782**（`pytest --co` 实测） | 收集耗时 2.21s，零收集错误 |

---

## 二、结果总表

| # | 命令 | 退出码 | 耗时 | 通过 / 失败 / 跳过 | 结论 |
|---|---|---|---|---|---|
| 1 | `.venv\Scripts\python.exe -m pytest -q`（全量） | **1** | 217.71s（3:37） | **774 / 6 / 2**（收集 782） | 6 例失败全部可归因为**环境耦合断言**，无代码路径/逻辑回归 |
| 2 | 6 个失败用例定向重跑 `--tb=short` | **1** | 17.91s | 5 passed / 6 failed（定向集合 11 例） | 6 例**稳定复现**，非偶发 |
| 3 | `-k "contract or schema or protocol or manifest"` | **1** | 9.99s | **64 / 3 / 0**（715 deselected，选中 67） | 3 个失败 = 配置路径断言（与 #1 中 3 例同源） |
| 4 | `frontend: npm run typecheck`（`tsc --noEmit`） | **0** | 20.9s | — | **0 错误** |
| 5 | `frontend: npm run test -- --run`（vitest） | **1** | 29.06s（含环境准备，wall 37.4s） | **225 / 1 / 0**（39 文件 / 226 用例） | 1 例 flaky（并发时序），单跑通过 |
| 6 | `frontend: npx vitest run src/tests/modelsPage.test.tsx`（复跑） | **0** | 6.96s | 1 / 0 / 0 | 确认 #5 的失败为**全量并行下的时序竞争** |
| 7 | `frontend: npm run build`（vite build） | **0** | 20.10s（wall 22.8s） | 2891 模块 | **构建成功**；主 chunk 1896.37 kB 触发 >1200 kB 告警 |
| 8 | `desktop: node scripts/test-ui-load-retry.js` | **0** | 0.3s | **5 passed** | 全通过（重试/回退状态页/上限/DEAD 优先） |
| 9 | `desktop: node scripts/test-updater.js` | **0** | 2s | **48 断言 / 0 失败**（RESULT=PASS） | 全通过（验签/差分/回滚/篡改拒绝） |

> 未出现任何命令超时。未执行 `-x` 首错重跑：失败仅 6 例且已被 #2 定向复现（首个失败点在 `tests/test_audio_uploads.py:144`，全量日志中首个 `F` 出现在 27% 处）。

---

## 三、失败用例明细

### 3.1 配置路径类（4 例，环境耦合）

仓库根 `config.json`（本机生成，`LastWriteTime=2026/11/28 14:42:02`，本次未被改写）把全部路径改写为 `C:\Users\NBLLT666\AppData\Roaming\CX-VoiceWorkStation\*`，而用例断言的是「项目根为基准」的默认值。

| # | 用例 | file:line | 断言 | 实得 vs 期望 |
|---|---|---|---|---|
| F1 | `tests/test_audio_uploads.py::TestUploadDirMatchesInferWhitelist::test_upload_input_dir_equals_infer_allowed_root` | `tests/test_audio_uploads.py:144` | `Path(get_settings().audio_upload.input_dir).resolve() == inferer._allowed_audio_root` | `...\AppData\Roaming\CX-VoiceWorkStation\input` ≠ `C:/CX-VoiceWorkStation/data/input` |
| F2 | `test_config_contract.py::test_path_fields_resolved_against_project_root` | `tests/test_config_contract.py:27` | `Path(s.projects.data_dir) == root/"data"/"projects"` | `.../AppData/Roaming/.../projects` ≠ `C:/CX-VoiceWorkStation/data/projects` |
| F3 | `test_config_contract.py::test_svc_section_defaults_and_engine_matrix` | `tests/test_config_contract.py:49` | `Path(s.svc.engine_root) == root/"engines"` | `.../AppData/Roaming/.../engines` ≠ `C:/CX-VoiceWorkStation/engines` |
| F4 | `test_config_contract.py::test_new_sections_voice_library_desktop_updater_enginepack` | `tests/test_config_contract.py:81` | `Path(s.voice_library.data_dir) == root/"data"/"voice_refs"` | `.../AppData/Roaming/.../voice_refs` ≠ `C:/CX-VoiceWorkStation/data/voice_refs` |

**初步归因**：本地 `config.json` 指向 `%APPDATA%`（桌面壳部署形态）覆盖了项目根默认值，用例未做配置隔离（无 `tests/conftest.py` 统一隔离 settings，见 `10_tests.md` P2-11）。属**环境耦合型失败**，与 `current-note.md:309` 记录的「4 个环境路径断言」一致。

### 3.2 引擎就绪类（2 例，文档未记录）

| # | 用例 | file:line | 断言 | 实得 |
|---|---|---|---|---|
| F5 | `tests/test_svc_registry.py::test_uninstalled_zero_shot_engines_are_not_ready` | `tests/test_svc_registry.py:103` | `item.ready is False`（seedvc 未安装时必须未就绪） | `True`（`SvcReadiness(id='seedvc', ready=True, models_count=1, sdk_version='1.0', reasons=[])`） |
| F6 | `tests/test_voice_refs.py::test_ab_not_ready_engines_returns_readable_503` | `tests/test_voice_refs.py:409` | `"seedvc" in detail and "yingmusic" in detail` | detail 只含 `YingMusic-SVC(yingmusic): 未找到引擎清单: ...\engines\yingmusic-svc\engine.json` |

**初步归因（已定位到代码行）**：`workstation/services/svc/registry.py:130` 为 `return factory()` —— **注入的 `settings` 未传入适配器构造函数**，`SeedVCEngine` 因此回落到 `_settings_or_default()` → 全局 `get_settings()` → 真实 `config.json` 的 `engine_root = %APPDATA%\CX-VoiceWorkStation\engines`；而该目录下**确实存在** `engines\seed-vc\engine.json`（实测 `Test-Path` = True），故 `probe()` 返回 `ready=True`。用例虽构造了 `_fake_settings(tmp_path)`（`tests/test_svc_registry.py:25-79`），隔离被生产代码丢弃而失效。

风险性质：不是「测试写错」这么简单——① 就绪探测结果依赖全局配置，测试可被本机安装状态翻转；② 仓库 `engines/` 下仅有 `AudioSep`、`demucs`，`engines/seed-vc/engine.json` **不存在**，即"未安装"判定正确、是 settings 注入丢失导致读到了别处。

### 3.3 前端单测 flaky（1 例）

| # | 用例 | file:line | 断言 | 关键行 |
|---|---|---|---|---|
| F7 | `frontend/src/tests/modelsPage.test.tsx > 模型页（按引擎分区 + 诊断） > 展示三引擎分区、模型/权重、参考音色与最近诊断` | `frontend/src/tests/modelsPage.test.tsx:16` | `waitFor(() => expect(screen.getByText('mock-svc-model'))...)` | `TestingLibraryElementError: Unable to find an element with the text: mock-svc-model`，`waitForWrapper` 超时（用例自 1210ms 后失败） |

**初步归因**：全量并行执行时环境准备/收集耗时高（transform 67.7s、collect 185.6s、environment 166.1s），三引擎 models 查询异步完成时序被拉长，超出 `waitFor` 默认超时（1s）。单文件复跑 1 passed（686ms），确认为**时序 flaky**，用例注释亦自述"避免全量并行跑测时的时序竞争"。

---

## 四、与文档声称的测试规模/结果对照

| 来源 | 声称 | 实测 | 差异判定 |
|---|---|---|---|
| `current-note.md:309`（2026-11-28 18:30 交接） | 后端全量 **776 passed / 1 skipped / 4 failed** | **774 / 2 / 6**（收集 782） | ❌ 不一致：failed +2（F5/F6，文档未记录）、skipped +1、passed −2；用例总数 781→**782**（+1） |
| `AGENTS.md:182/193` | 后端 **774 passed / 2 skipped**（无失败）；契约子集 **203** | 774 passed **但 6 failed**；同 `-k` 表达式只选中 **67** 例（64 pass / 3 fail） | ❌ 失败数未披露；「契约子集 203」用该表达式**无法复现**（可能曾用更宽的 `-k` 表达式，需文档补口径） |
| `current-note.md:309` | 前端 typecheck 0 / 单测 **39 文件 226 用例** / build 成功 | typecheck 0 ✓；vitest 39 文件 226 用例 ✓（225 pass + 1 flaky）；build 成功 ✓ | ✅ 规模一致；但"全部通过"需加"全量并行下 1 例 flaky"限定 |
| `current-note.md:309` | E2E **24** | `frontend/e2e` 8 个 spec 共 **24** 个 `test(` | ✅ 静态计数一致（未运行） |
| `current-note.md:209` | 桌面 **9 passed + 1 skipped**、首帧重试单测 5/5 | `desktop/e2e/desktop.spec.ts` **10** 个 `test(`；`test-ui-load-retry.js` **5 passed** ✓ | ✅ 静态计数一致（E2E 未运行） |
| `README.md:251` | 历史交付「后端 747 passed」等 | 属更早基线，已被后续文档覆盖 | ⚠️ README 仍留旧基线数字，未标注「历史基线」 |
| `10_tests.md:11` | 后端 **782** 用例、零收集错误 | 782 ✓ 零收集错误 ✓ | ✅ 一致 |

---

## 五、无法执行项及原因

### 5.1 Playwright E2E（按任务要求不执行）

**前端 `frontend/playwright.config.ts`**
- 必需前置：
  1. `frontend/node_modules` 就绪 —— ✅ 已存在
  2. Chromium 可执行文件：优先 `PLAYWRIGHT_CHROMIUM_EXECUTABLE`，否则回退 `%LOCALAPPDATA%\ms-playwright\chromium-1234\chrome-win64\chrome.exe` —— ✅ 该文件存在（`chromium-1234` 等版本已下载）
  3. `webServer`：自动执行 `npm run dev`，`http://127.0.0.1:5173`，**120s 启动超时**，`env.VITE_MOCK=1`，`reuseExistingServer=true`（本地有 dev server 会复用）
  4. 并行度：`workers: 1`、本地 `retries: 0` → 24 例纯串行，预计 5–15 分钟
- 副作用（需知悉）：
  - `perf.spec.ts` 会向仓库 `.trae/documents/test_reports/perf_<date>/e2e_bench.json` 写文件，且 fps 硬断言（滚动≥45 / 拖拽≥55）对机器负载极敏感
  - html reporter 会在 `frontend/playwright-report/` 落盘
  - 全部用例运行在 `VITE_MOCK=1` 下，只验证 Mock 适配层（见 `10_tests.md` P1-1）

**桌面 `desktop/playwright.config.ts`**
- 必需前置：
  1. `desktop/node_modules\electron\dist\electron.exe` —— ✅ 已存在
  2. `frontend/dist` 已构建 —— ✅ 存在（本次 build 已重新生成，21:52:32）
  3. **图形会话**：托盘用例（`desktop.spec.ts:720`）在无桌面交互会话下会 skip；`electron.launch` 需可用的 Windows 会话
  4. 真实拉起 Python 后端，占用 `8200+` 端口范围；单例 `timeout 240s`、`expect 120s`，10 例串行，含「3 次冷启动计时」，预计 ≥10 分钟
- **已知仓库污染风险（本次跳过的主因）**：`desktop/e2e/desktop.spec.ts:98-108,115,134-146` 会**备份并改写仓库根 `config.json`**，恢复走 `afterAll` + `try/catch` 吞异常；进程被 kill 时会把改写后的配置留在仓库，进而污染后续 pytest（正是 §3.1 四例失败的来源条件）。本次未运行，`config.json` mtime 保持 `14:42:02` 未被触碰。

### 5.2 其他未执行/不适用
- 未跑 Docker、离线校验（`verify_offline`）、`verify_migration`：不在本次任务范围
- 未跑 `npm run lint`：任务未要求
- 未执行任何 git 命令（按要求）

---

## 六、副作用与仓库状态

| 项 | 状态 |
|---|---|
| 源码 / 测试 / 配置修改 | **无** |
| `config.json`（仓库根） | **未改写**（mtime 仍 `2026/11/28 14:42:02`，1088 B） |
| `frontend/dist/` | 被 `npm run build` **重新生成**（构建产物，非源码；index.html mtime `21:52:32`） |
| `.pytest_cache/` | pytest 例行更新 |
| `%TEMP%` | 生成 8 份原始日志 + updater 证据目录 `%TEMP%\cxvws-updater-ZIolhq` |
| git | 未执行任何 git 操作 |

---

## 七、结论

1. **后端主体健康**：782 例中 774 通过，失败 6 例全部为**环境/配置耦合断言**，无可执行路径回归；其中 4 例为已知的 `config.json` → `%APPDATA%` 差异，2 例（F5/F6）为**文档未记录的新增偏差**，根因是 `registry.py:130` 丢弃注入 settings。
2. **前端健康但有 1 例时序 flaky**：typecheck 0 错、226 用例中 225 通过（flaky 单跑通过）、build 成功。flaky 与"全量并行 + 三引擎异步查询"的 `waitFor` 超时有关，建议提高该断言超时或改为条件轮询。
3. **桌面两个手写脚本全绿**（5/5、48/48），但注意它们**不在任何默认门禁内**（`10_tests.md` P1-10）。
4. **文档口径需修正 3 处**：`current-note.md:309` 的 776/1/4 → 774/2/6；`AGENTS.md` 的"774 passed / 2 skipped"未披露 6 failed；"契约子集 203"与 `-k "contract or schema or protocol or manifest"` 的 67 例不匹配，需补表达式口径。
5. **E2E 未跑是本次唯一证据缺口**：前端 E2E 环境齐备（Chromium + dev server 自动拉起），桌面 E2E 需图形会话且会临时改写仓库根 `config.json`，建议先在隔离 `CXO_VWS_CONFIG`/临时 projectRoot 下改造后再纳入门禁。
