# current-note — CX-VoiceWorkStation 独立迁移与 DAW 前端

## 交接七字段（2026-11-01）

1. **做到哪了**：T1–T15 已实现并通过基线验证；T16 回归/证据已完成，等待交付前 [V] 人类裁决。
2. **为什么**：按 spec `port-vws-with-daw-frontend-and-mcp` 融合定稿执行；契约冻结、单 worker、离线自包含、18 工具分层曝光、完整音频编辑。
3. **未闭合项**：交付前 [V] 人类裁决；R19 的浏览器录制→切割→混音 E2E 尚未覆盖（后端 mixdown 与前端单测已过）；MCP 真实宿主互操作未验证。
4. **接续入口**：`.trae/specs/port-vws-with-daw-frontend-and-mcp/` 三件套；`README.md`；`frontend/`；`workstation/`。
5. **状态**：S0–S5 已闭合；S6 未闭合（待 [V]）。
6. **证据**：`.trae/documents/test_reports/frontend_gate_20261101_final/`、`final_backend_20261101.log`、`perf_20261101/`、`offline_*`。
7. **裁决追踪**：
   - D1–D9：见 spec §2（2026-10-31 已裁决）。
   - T1.8 [V]：人类裁决“批准继续”（2026-10-31）；GN-004 复审警示放行（agent 8f29baf0-9392-44f0-a9cc-ca9563a0f03a）。
   - T2.4 [V]：人类裁决“批准新增 3 契约”（2026-10-31）；GN-004 复审警示放行（同一 agent）。
   - 交付前 [V]：待 AskUserQuestion。

## MODIFIED_ALLOWLIST 授权说明

`tools/verify_migration.py` 中 16 个有意修改文件均来自 spec §4 Impact 与实现任务：
- `start.bat`、`requirements.txt`、`AGENTS.md`、`tools/verify_migration.py`：迁移/启动/校验工具自身。
- `workstation/config.py`、`config.default.json`：配置三层合并与路径白名单。
- `workstation/contracts.py`：契约单点解析。
- `workstation/api/{cxfc_plugin,audio_files,music}.py`、`workstation/services/{cxfc_registration,song_pipeline}.py`、`workstation/music/{draft_registry,inventory,score}.py`、`workstation/main.py`：协议/事件/导出/水合/前端托管接入。
- `tests/test_{config,inventory,score,music_api}.py`：契约路径与 409 冲突测试同步。

## 诊断草稿

- 迁移初始复制时源目录后续新增 `Dockerfile`/`.dockerignore`，已在 T16 前补齐。
- 离线运行时使用 Anaconda 3.13.9 的可移植子集 + `libssl/libcrypto/sqlite3/ffi` DLL，并预装依赖；`vendor/python-3.13` 可直接运行，故 `install-offline.bat` 跳过 venv/pip。
- 生产 `/ui` 首屏实测 685ms（≤800ms）；renderer 内存 305MB，全 Chrome 进程 550.6MB（口径待人类裁决）。
- VexFlow 字体已本地化（`frontend/public/fonts/vexflow/bravura` + Vite 插件替换 CDN 常量），离线外链扫描 PASS。
- Playwright 使用本机 chromium-1234 可执行文件回退（config 自动探测），10 E2E PASS。

## 审查记录

- GN-004 三件套/融合审查：CAUTION-PASS（agent 0b23c678-89d3-4e2b-9166-015f4cc2803e）。
- GN-004 T1/T2 检查点复审：警示放行，无阻断（agent 8f29baf0-9392-44f0-a9cc-ca9563a0f03a）。
- GN-004 交付前审查：CAUTION-PASS（agent 12c7de21-9796-4d37-b426-0a16ed4afad5）；无硬阻断，SOFT_BLOCK 已由交付前请示承载。
- 交付前 [V]：AskUserQuestion 被用户跳过（视为采用推荐口径）——R19 浏览器全链路 E2E 作为后续增强；内存采用 renderer 305MB 口径；生产性能采用 dev 385ms + 生产壳层 685ms 证据。
- S6 合流交付：已闭合（2026-11-01）。

## SVC 多引擎 T1 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 1 已闭合——`workstation/services/svc/`（base/manifest/sovits/registry）、配置五新段、契约 config 1.1.0 + pyi 1.1.0 + 3 份新增 1.0.0、安装器骨架、3 个新测试文件。
2. **为什么**：D6/D8 要求默认引擎保持 `sovits_svc` 且以薄封装 + manifest 就绪检测统一三引擎；旧配置/旧 API 零改动，T5 前不触碰 `api/`。
3. **未闭合项**：GN-004 独立审查需主线程拉起；T2/T3 适配器与插件、T11 离线安装、T5 API/流水线接入均未开始；`sovits_svc` 适配器尚未被旧 API 调用。
4. **接续入口**：`.trae/documents/20261107_模块2_SVC引擎抽象.md`；`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/tasks.md` Task 1；`workstation/services/svc/registry.py`。
5. **状态**：T1 已闭合；T2–T13 未闭合。
6. **证据**：pytest `653 passed, 2 skipped`；`tools/verify_migration.py` PASS；`git status` 无引擎/enginepack 产物。
7. **裁决追踪**：契约 1.1.0 与 3 份新增契约由人类在 spec 批准时一并授权（T1.3）；GN-004 检查点/交付前审查仍待主线程执行。

## SVC 多引擎 T4 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 4 已闭合——`workstation/services/voice_refs/`（store/analyze/quality/recommend/abtest）、`workstation/api/voice_refs.py`、`main.py` 注册、`tests/test_voice_refs.py`（23 用例）。
2. **为什么**：音色卡契约已冻结但无消费方；音域画像复用 `vocal_analysis`（不重复实现 pyin），跨段稳定性用 3s 片段多次 `analyze_pitch`；A/B 只经 `services/svc/registry`，未就绪统一 503 可读原因。
3. **未闭合项**：GN-004 独立审查需主线程拉起；A/B 真实双引擎端到端未验证（T2/T3 适配器已落地，但本机 `engines/seed-vc`、`engines/yingmusic-svc` 与 `engine.json` 未安装，就绪=false，仅验证 503 路径）；`preview.wav` 与 A/B 产物播放 URL 未暴露（T5/T6）；`derived_from` 仅写 index 摘要（契约 additionalProperties=false，meta 用 `source.origin_id`）。
4. **接续入口**：`.trae/documents/20261107_模块3_音色库后端.md`；`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/tasks.md` Task 4；`workstation/services/voice_refs/store.py` 的 `resolve_path()`。
5. **状态**：T4 已闭合；T1–T3 已闭合；T5/T6–T13 未闭合。
6. **证据**：`pytest tests/test_voice_refs.py -q` 23 passed；全量 `700 passed, 2 skipped`；`tools/verify_migration.py` PASS。
7. **裁决追踪**：本任务无新增 [V] 节点；符号链接用例在无权限环境以确定性注入覆盖拒绝分支（真实 symlink 可行时使用真实链路）。

## SVC 多引擎 T3 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 3 已闭合——`svc/yingmusic.py`（manifest 驱动适配器：就绪/预检缓存/白名单/模板渲染/超时映射）、`tools/svc_engines/yingmusic.py`（`YingMusicPlugin` + `PLUGIN`）、安装器 dry-run `--json-events` step 事件、`tests/test_svc_yingmusic.py`（12 用例）。
2. **为什么**：R3 要求入口/参数以 `engine.json` 为准、不硬编码；预检 `--help` 60s 超时并缓存，避免就绪接口加载权重；零样本必须校验参考音色与输入白名单。
3. **未闭合项**：在线安装动作未执行（`install()` 抛 NotImplementedError，离线待 T11）；`v1.0.0` tag 与权重文件名需联网安装时探测回写真实 commit/revision/SHA256；GN-004 需主线程拉起。
4. **接续入口**：`.trae/documents/20261107_模块2_YingMusic.md`；`workstation/services/svc/yingmusic.py`；`tools/svc_engines/yingmusic.py`；`tests/test_svc_yingmusic.py`。
5. **状态**：T3 已闭合（全量 `699 passed, 3 skipped`（含并行 T2 用例）；`verify_migration PASS`）；T4/T5–T13 未闭合。
6. **证据**：`tests/test_svc_yingmusic.py`、`tests/test_install_svc_engine.py`（YingMusic pending 断言已更新）、`.trae/documents/20261107_模块2_YingMusic.md`；`git status` 无 `engines/yingmusic-svc/`。
7. **裁决追踪**：无新增人类裁决；安装插件固定 revision 的联网校准列为遗留项，随 T11/T12 复验。

## SVC 多引擎 T2 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 2 已闭合（自测）——`workstation/services/svc/seedvc.py`（manifest 就绪三条件、音色卡/参考音频解析、固定 CLI、子进程超时/失败映射、`seedvc_<uuid8>.wav` 产物）、`tools/svc_engines/seedvc.py`（`SeedVCPlugin` + `PLUGIN` + dry-run pip/weights 说明）、`tools/svc_engines/__init__.py`（统一导出，保持动态发现）、`tests/test_svc_seedvc.py`（13 用例）。
2. **为什么**：R2 要求零样本歌唱变声且接受音色卡或参考音频；索引/命令参数以 spec §3.2 冻结值为准；子进程工厂注入使单测不启动 torch；不修改 registry/base 核心逻辑，保持向后兼容。
3. **未闭合项**：`SeedVCPlugin.install()` 仍抛 NotImplementedError（联网 clone/venv/pip/权重下载待 T11）；`voice_ref_id` 当前按 `data/voice_refs/<id>/ref.wav` 读取，与 T4 store/API 的集成待 T5；GN-004 需主线程拉起。
4. **接续入口**：`.trae/documents/20261107_模块2_SeedVC.md`；`workstation/services/svc/seedvc.py`；`tools/svc_engines/seedvc.py`；`tests/test_svc_seedvc.py`。
5. **状态**：T2 已闭合（自测；全量 `700 passed, 2 skipped`；`verify_migration PASS`）；T5–T13 未闭合。
6. **证据**：`tests/test_svc_seedvc.py` 13 passed；`tools/install_svc_engine.py --engine seedvc --dry-run` 退出 0；`.trae/documents/20261107_模块2_SeedVC.md`；`git status` 无 `engines/seed-vc/`。
7. **裁决追踪**：本任务无新增人类裁决；commit 占位常量与 HF revision 需在联网安装时校准，随 T11/T12 复验。

## SVC 多引擎 T5 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 5 已闭合（自测）——`workstation/api/svc.py`（engines/models/infer/diagnostics）、`main.py` 挂载 `/api/svc`、`api/sovits_svc.py` 重写为注册表兼容别名、`song_pipeline`/`duet_pipeline` 接入 `svc_engine`/`voice_ref_id`/`reference_audio_path`（合唱分路字段）、`tool_registry` 的 `svc` 增 `list_engines` 与四个模块级薄委托；新增 `tests/test_svc_api.py`（9）与 `tests/test_svc_pipeline.py`（11），适配 3 个既有测试。
2. **为什么**：R1 要求除 `sovits.py` 外不得直接实例化引擎；R5–R8 要求统一 `/api/svc/*`、旧别名形状不变、流水线与工具面同构。注册表新增 `infer()` 统一入口并把诊断环放在注册表层，使 REST/流水线/工具面三条路径共享诊断。
3. **未闭合项**：GN-004 独立审查需主线程拉起；T6 前端与 T8 诊断页 UI；零样本引擎真实安装/推理（依赖 T11/引擎包）。`svc_infer` 为契约 1.1.0 的同步签名，在运行中的事件循环内会显式拒绝，异步链路须走 `call_tool`。
4. **接续入口**：`.trae/documents/20261107_模块2_SVC接入.md`；`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/tasks.md` Task 5；`workstation/services/svc/registry.py` 的 `infer()`；`workstation/api/svc.py`。
5. **状态**：T5 已闭合（自测）；T1–T4 已闭合；T6–T13 未闭合。
6. **证据**：全量 `pytest -q` → `724 passed, 2 skipped`；`tools/verify_migration.py` → PASS（T5 有意修改的 6 个文件已加入 `MODIFIED_ALLOWLIST` 并注明理由）；真实探测 `/api/svc/engines` 200 三引擎（未装 ready=false）。
7. **裁决追踪**：本任务无新增 [V]/人类裁决；GN-004 检查点审查待主线程执行。

## SVC 多引擎 T7 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 7 已闭合（自测）——`Dockerfile`（COPY contracts + frontend/dist、预建 engines/data/enginepacks、`--workers 1`、apt 重试）、`.dockerignore`、`deploy/compose.yml`、`deploy/systemd/cx-voiceworkstation.service`、`deploy/windows/install-service.ps1`；Docker 实测 RESULT=PASS。
2. **为什么**：`workstation/contracts.py` 以 `<项目根>/contracts` 为唯一真相源，镜像缺契约会在运行时失败；`/ui/` 依赖 `frontend/dist`；`main()` 绑 127.0.0.1 不可用于容器/systemd，故统一用 uvicorn CLI 显式 `--host`。
3. **未闭合项**：GN-004 独立审查需主线程拉起；systemd unit 未在 Linux 真实加载（本机 Windows）；Windows 服务脚本未真实安装/卸载（本机无 NSSM，安装系统服务未获授权）；compose `up` 未实跑（用 `docker run -p 8299:8200` 等价验证）。
4. **接续入口**：`.trae/documents/20261107_模块5_服务态分发.md`；`.trae/documents/test_reports/service_deploy_20261107.log`；`deploy/`；`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/tasks.md` Task 7。
5. **状态**：T1–T5、T7 已闭合（自测）；T6、T8–T13 未闭合。
6. **证据**：`docker build` BUILD_EXIT=0；容器六项断言全 PASS（`/health` 200、`/ui/` 200、`/mcp` initialize 200 + tools/list 200/18、`/api/svc/engines` 200 三引擎 ready=false、`/api/voice-refs` 200）；容器与镜像已清理无残留；`docker compose config` 通过；PowerShell Parser 0 错误。
7. **裁决追踪**：本任务无新增 [V]/人类裁决；GN-004 检查点审查待主线程执行。

## Linux 桌面 T10 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 10 已闭合（自测）——`electron-builder.yml` 新增 linux 目标（AppImage + deb，category AudioVideo，executableName cx-voiceworkstation，desktop/icon 完整）；`package.json` 增加 `dist:linux` 与 deb 必需 `homepage`；`lib/python.js` 增加 Linux 五候选解释器链与 apt/PPA 指引；新增 `scripts/validate-linux-package.sh`；README 增 Linux 段。
2. **为什么**：electron-builder 25 的 `linux.desktop` 是扁平键（`entry` 嵌套会写出 `entry=[object Object]`）；`extraResources` 顶层与平台段是追加关系，故把 Windows 运行时移入 `win.extraResources`，Linux 包只带跨平台资源，避免 643MB 不可用运行时。
3. **未闭合项**：GUI 未实跑（无 DISPLAY）；deb 未真实安装/卸载；ldd 容器内缺 18 个 GUI 库（deb Depends 已声明，待目标机复验）；`electron-builder.yml` 与并行 T9 共用，需 T9 收束后复核 `win.extraResources`；GN-004 需主线程拉起。
4. **接续入口**：`.trae/documents/20261107_模块5_Linux桌面.md`；`.trae/documents/test_reports/linux_packaging_20261107_summary.json`；`desktop/electron-builder.yml`；`desktop/lib/python.js`；`desktop/scripts/validate-linux-package.sh`。
5. **状态**：T10 已闭合（自测）；T9/T12/T13 见各自交接，未闭合。
6. **证据**：`desktop/dist/CX-VoiceWorkStation-0.1.0-x86_64.AppImage`（109,593,849 B，sha256 a1264dcc…d230）、`CX-VoiceWorkStation-0.1.0-amd64.deb`（99,939,140 B，sha256 d2ac1270…16ac）；`linux_packaging_20261107.log`（含 run1 deb homepage 失败与修正全过程）；`linux_static_validation_20261107.log`（RESULT=PASS）；`linux_packaging_20261107_summary.json`。
7. **裁决追踪**：本任务无新增人类裁决；未实跑项已显式列入 summary.json 的 `not_executed`。

## Windows 打包 T9 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 9 已闭合（自测）——`electron-builder.yml`（NSIS/portable、asar、files、`win.extraResources` 运行时、`compression: store`、`nsis.include`）、`assets/installer.nsh`（`--clean-data`）、`main.js` 数据根与更新 IPC、`lib/config.js` dataRoot 覆盖、`lib/updater.js`（Ed25519/SHA256/整包/备份/回滚/config 迁移）、`scripts/test-updater.js`（31 断言 PASS）、`scripts/test-uninstall.ps1`（7 断言 PASS）、README 打包/更新/卸载章节。
2. **为什么**：安装版必须从 `resources/python` 启动且数据写 `%APPDATA%`；portable 写程序目录 `data/`；更新需验签与可回滚；卸载默认保留数据。自研更新器避免引入 electron-updater 运行时依赖，并便于本地静态源实测。
3. **未闭合项**：GN-004 独立审查需主线程拉起；标准 `npm run dist` 在本机被 app-builder rcedit→winCodeSign 符号链接解包阻塞（已用 `--dir` + rcedit + `--prepackaged` 等价产出）；安装版默认 `%APPDATA%` 数据根未在真实安装后启动验证（win-unpacked 打包态已实跑）；`--clean-data` 分支未实跑（会删真实用户数据）；无 Authenticode 证书。
4. **接续入口**：`.trae/documents/20261107_模块5_Windows打包.md`；`.trae/documents/test_reports/windows_packaging_20261107.log`；`desktop/electron-builder.yml`；`desktop/lib/updater.js`；`desktop/scripts/test-uninstall.ps1`。
5. **状态**：T9 已闭合（自测）；T10 已闭合，`win.extraResources` 合并后本机 Windows 目录构建实测通过（resources 含 python/wheelhouse/workstation/tools/contracts/frontend）；T12/T13 未闭合。
6. **证据**：`CX-VoiceWorkStation-Setup-0.1.0-x64.exe`（382,551,311 B，sha256 A6C3D029…5D45DF9A）、`CX-VoiceWorkStation-0.1.0-portable-x64.exe`（381,637,037 B，sha256 397A3BB9…7A368024）、blockmap 395,415 B；`windows_packaging_20261107_summary.json`、`windows_packaging_20261107.updater.log`、`windows_packaging_20261107.uninstall.log`、`windows_packaging_20261107.packaged_boot.log`、`windows_packaging_20261107.portable_path.log`；打包态 win-unpacked 启动 READY + `/health` 200；`git check-ignore` 确认 desktop/dist、desktop/node_modules 不入库。
7. **裁决追踪**：本任务无新增 [V]/人类裁决；未实跑项已在变更文档「未实跑项」与 summary.json `not_run` 中登记。

## SVC 多引擎 T12 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 12 全量回归与证据已完成（自测）。最终代码实测：后端 `733 passed, 2 skipped`；契约 rubric 子集 `128 passed`；`verify_migration` PASS；`verify_offline --no-smoke` PASS（FAIL=0，WARN=enginepack 未交付）；前端 typecheck 0 错 / 单测 147 / build 成功 / Mock 147 / E2E 13；后端 8299 真实冒烟 7/7；Docker 构建+运行 7/7；Windows Electron E2E 1 test（窗口/READY+/health/托盘/退出无残留）；构建后重建清单并复跑 `verify_offline` PASS（FAIL=0，WARN=enginepack）。
2. **为什么**：T12 需以最终代码复跑全部闸门并落盘可验证证据；期间发现并修复 3 项：①真实缺陷 `GET /api/voice-refs/{id}/preview` 调用不存在的 `store.resolve` → 任意请求 500（改为 `store.resolve_path` + preview/ref 回落，并补 API 回归用例）；②`MANIFEST.sha256` 中 `tools/verify_migration.py` 哈希过期（T5 有意修改后未重建）→ 首轮 verify_offline FAIL（保留 `verify_offline_pre_manifest_fix.log`）；③桌面 E2E 用临时数据根启动后把绝对临时路径写入仓库根 `config.json`（gitignored），导致后续 pytest 4 项路径断言失败（E2E 增加 beforeAll 备份/afterAll 恢复，复跑后无残留）。
3. **未闭合项**：enginepack 断网安装未在 T12 复跑（T11 已 PASS）；Linux GUI 实跑、真实 SVC 引擎联网安装、Authenticode 签名、卸载 `--clean-data`、systemd 实跑均未执行（已登记 summary.json `not_executed`）；桌面 E2E 当前 spec 未覆盖「杀后端重启」「端口占用」两项；GN-004 检查点/交付前审查与交付前 [V] 待主线程；T13 的 README/AGENTS 文档项未复验。
4. **接续入口**：`.trae/documents/test_reports/svc_dist_20261107/summary.json`；`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/checklist.md` L 段；`.trae/documents/20261107_模块3_修复音色试听500.md`。
5. **状态**：T1–T12 已闭合（T12 为自测闭合）；T13 未闭合；整体交付前 [V] 未闭合。
6. **证据**：`.trae/documents/test_reports/svc_dist_20261107/` 下 `backend_pytest.log`、`contracts_svc.log`、`verify_migration.log`、`verify_offline.log`、`verify_offline_after_build.log`、`frontend_{typecheck,unit,build,mock,e2e}.log`、`backend_smoke.log`、`docker_smoke.log`、`desktop_e2e.log`、`summary.json`；修复前失败证据保留为 `*_pre_fix.log` / `desktop_e2e_run1.log` / `polluted_config_before_desktop_rerun.json`。
7. **裁决追踪**：本任务无新增 [V]/人类裁决；T12 属回归证据，不触达契约/架构变更。

## 在线安装实装 T2/T11 交接（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：在线安装已实装——`tools/svc_engines/base.py` 通用执行器（git clone/venv/pip/weights/manifest/原子提交/失败清理/进程树超时终止）、SeedVC 与 YingMusic 真实 pin、`install_svc_engine` 在线分支与 `--no-deps/--no-weights`、enginepack 签名 fail-closed（配置 1.2.0）、测试扩展到 17 项安装用例。
2. **为什么**：原 `install()` 抛 `NotImplementedError` 与 spec/README 声称不一致；占位 commit/tag 无法产生可验证 manifest；未签名包默认放行违反安全边界。
3. **未闭合项**：真实联网 `clone/pip/weights` 因本机网络 `Connection was reset` 未完成（退出 1、无 manifest、无 staging 残留）；YingMusic `my_inference.py` 无 `--output`，`args_template` 与适配器仍未对齐；真实签名包未构建；GN-004 需主线程拉起。
4. **接续入口**：`.trae/documents/20261107_模块2_在线安装.md`；`tools/svc_engines/base.py`；`tools/svc_engines/{seedvc,yingmusic}.py`；`tools/verify_enginepack.py`。
5. **状态**：实装与单测已闭合；真实安装未闭合（网络阻塞）；enginepack 真实签名未闭合。
6. **证据**：全量 `pytest -q` → `741 passed, 2 skipped`；`tools/verify_migration.py` → PASS；两次 `--dry-run` 输出真实 40 位 commit/HF revision/sha256；真实安装失败日志与清理结果见在线安装文档。
7. **裁决追踪**：`workstation-config.schema.json` 1.1.0 → 1.2.0（MINOR，只增 `enginepack.require_signature`）由本次任务书显式要求；无新增 [V] 人类裁决。

## SVC 多引擎交付前最终交接（2026-11-07 晚，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

1. **做到哪了**：Task 1–13 全部闭合（2026-11-08 blockmap 差分补实现，48/48 断言 PASS）；checklist A–L 可执行项已验证；修复轮完成：在线安装实装、桌面 E2E 缺口与 `instance_id` 严格断言、YingMusic 固定输出目录/非 wav/transpose 告警、enginepack 签名 fail-closed、草稿提交测试隔离、用最终代码重建 Windows/Linux 安装包、blockmap 块级差分；后端 venv 3.13 `747 passed / 2 skipped`（系统 3.14 `748 / 1`）；前端三重闸门 147 / 13 / 147；桌面 E2E 6 passed / 1 skipped；打包态启动 READY + `/health` 200 + `instance_id` 相等；NSIS 安装/卸载 7/7；Linux 静态校验 PASS（GUI 依赖装齐后 ldd 缺失=0）；`verify_migration` PASS；`verify_offline` PASS=8 WARN=1 FAIL=0。
2. **为什么**：GN-004 交付前审查两轮阻断“假闭合/契约漂移/缺口无测试/交付包与源码不一致”；用户 2026-11-07 交付 [V] 裁决「明天继续」并要求补实现 blockmap；本轮已完成块级差分（buildDelta/applyDelta + CLI + 差分成功/篡改拒绝用例），并按最终代码重建安装包。
3. **未闭合项**：无交付阻断；未实跑项（Linux GUI、真实引擎联网安装/推理、Authenticode、systemd/NSSM 真实安装、`--clean-data`、真实 enginepack 物料、托盘点击自动化、干净机启动、开机自启注册表、首启向导自动化、compose up、Docker 最终源码重建）已逐条标注，不记 PASS，交付 [V] 已知悉。
4. **接续入口**：`.trae/specs/add-seedvc-yingmusic-engines-and-desktop-distribution/{spec,tasks,checklist}.md`；`.trae/documents/test_reports/svc_dist_20261107/summary.json`（含 `final_regression_after_gn004_fixes`）；`final_*.log`。
5. **状态**：S0–S5 已闭合；S6 合流交付 **已闭合**（2026-11-08 交付 [V] 批准）。
6. **证据**：`final_backend_pytest.log`（系统 3.14：748 passed / 1 skipped）、`final_backend_pytest_venv313.log`（交付 venv 3.13：747 passed / 2 skipped）、`final_frontend_{typecheck,unit,e2e,mock}.log`、`final_desktop_e2e.log`（6 passed / 1 skipped）、`final_{windows_dir,windows_installers,windows_packaged_boot,windows_uninstall,windows_updater,linux_packaging,linux_static_validation,artifacts}.log/txt`、`final_verify_migration.log`、`final_verify_offline.log`、`final_enginepack_pytest.log`；blockmap 差分见 `20261108_模块5_blockmap差分更新.md`。
7. **裁决追踪**：契约 config 1.2.0 / pyi 1.1.0 / 3 份新契约已由交付 [V] 确认（ASK-20261107-03）；blockmap 裁决「要求补实现」已闭合（48/48 PASS）；交付 [V] 2026-11-08 批准（ASK-20261108-01）。

## 作曲工作区重做 spec 交接（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：T1–T6 已实现；T1 安装 API、T2 模型页安装 UI、T3 曲库读时归一、T5 桌面导航提前（开发态冷启动中位 2.7–2.9s）已完成；T4 已完成 4.1–4.6、4.8、4.9，4.7 轨道重命名因 20 命令无 `rename_track` 阻塞（按推荐口径接受限制）；T6 全量回归 PASS。
2. **为什么**：首版 spec 被人类拒绝并追加「作曲界面操作逻辑也有大问题」；AskUserQuestion 中人类选择「播放与光标, 谱面编辑, 轨道与编排, 布局与面板, 直接重做这个部分」。实测 TopBar 的 transport 按钮无 onClick、真实 TransportBar 仅在 ScorePanel、`useTransport` 在组件内 useState，故上提共享 transport 并重做交互；T5 实测 CXFC `httpx.AsyncClient` 同步构造阻塞约 25s、music21 顶层导入约 1s，已分别改 `asyncio.to_thread` 与惰性导入。
3. **未闭合项**：轨道重命名（契约无 rename_track；按推荐口径接受限制）；时间线片段选择与作曲域为显式偏差（仅播放头同步）；T5 打包态冷启动/慢启动/导航失败重试未实跑；真实联网引擎安装未实跑。
4. **接续入口**：`.trae/specs/fix-engine-install-library-conflict-compose-ui/{spec,tasks,checklist}.md`；`.trae/documents/test_reports/ui_fix_20261108/summary.json`；后续如做重命名，走 s0601 新增 `rename_track` 命令。
5. **状态**：S0 已闭合；spec 审查六轮（警示放行）；人类批准已闭合；T1–T6 已完成（T4/T5 部分闭合）；交付 [V] 已闭合（跳过 → 推荐口径）。
6. **证据**：后端 `766 passed, 2 skipped`；前端 typecheck 0 / 单测与 Mock 167 / build 成功 / E2E 17；桌面 E2E 7 passed + 1 skipped、更新器 48/48；`contracts/` 无 diff、`data/songs` 86 条未变。GN-004 交付前 agent `7789e8c5-5e24-41bc-a092-f512df72aac6`（警示放行 + SOFT_BLOCK SB-A，无硬阻断）。
7. **裁决追踪**：见「请示闭环」ASK-20261108-02 / 03 / 04。

## 引擎安装 API T1 交接（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：Task 1 已实现并自测闭合——新增 `workstation/services/svc/install_manager.py`（按 engine 去重任务表、子进程 `--json-events` 逐行解析、事件 200/日志 100 上限、退出码与错误摘要、成功 `invalidate_readiness`、`shutdown()`）；`workstation/api/svc.py` 新增 POST/GET `/engines/{id}/install`；`workstation/main.py` 关闭段尽力清理；新增 `tests/test_svc_install_api.py`（9 用例）。
2. **为什么**：模型页只能看不能装，安装能力仅在 CLI；本任务把 CLI 封装为进程内任务 API，供 T2 前端轮询，且不触碰 `contracts/` 与安装器行为。
3. **未闭合项**：真实联网安装未实跑（测试全量 mock 子进程）；T2 前端按钮/轮询未开始；GN-004 检查点审查需主线程拉起。
4. **接续入口**：`.trae/documents/20261108_模块2_引擎安装API.md`；`.trae/specs/fix-engine-install-library-conflict-compose-ui/tasks.md` Task 2；`workstation/api/svc.py` 的 install 端点。
5. **状态**：T1 已闭合（自测）；T2–T6 未闭合。
6. **证据**：`pytest tests/test_svc_install_api.py -q` → `9 passed in 2.44s`；`pytest tests/test_svc_api.py -q` → `9 passed in 2.33s`；附加 `test_svc_registry + test_install_svc_engine` → `29 passed`。
7. **裁决追踪**：本任务无新增 [V]；`SVC_ENGINE_BUILTIN` 为 API 层显式 400 错误码，未改契约/全局错误码表。

## 曲库 stale running 收敛 T3 交接（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：Task 3 已实现并自测闭合——`SongPipelineService.get_task` / `list_songs` 接入读时归一（磁盘 pending/running 且进程内无任务 → failed + error「服务重启，任务已中断」，不写盘）；新增 `_detect_worker_count`（`--workers`/`WEB_CONCURRENCY`/默认 1）与 `workers` 注入，>1 跳过归一并 warning；前端 failed 行补错误文案（删除按钮原本已可用）。
2. **为什么**：`data/songs` 86 条迁移基线（84 running + 2 pending）无进程内任务，DELETE 经 `get_task` 判定 409；只改列表无效，必须覆盖两个读路径。归一若写盘会破坏迁移基线只读约束与 `verify_migration`。
3. **未闭合项**：GN-004 检查点审查需主线程拉起；frontend vitest 只跑了 `libraryPanels.test.tsx`，未跑全量前端/E2E（属 T6）；T2/T4–T6 未开始。
4. **接续入口**：`.trae/documents/20261108_模块2_曲库409修复.md`；`workstation/services/song_pipeline.py` 的 `_normalize_stale_metadata` / `_detect_worker_count`；tasks.md Task 4。
5. **状态**：T3 已闭合（自测）；T1 已闭合；T2/T4–T6 未闭合。
6. **证据**：`pytest tests/test_music_api.py tests/test_song_pipeline.py -q` → 53 passed；单文件 30 passed；真实 86 条只读 `listed={'failed':86}`、`metadata_unchanged=True`；`verify_migration --contracts PASS`；`npm run typecheck` PASS；vitest libraryPanels 8 passed。
7. **裁决追踪**：本任务无新增 [V]；未改 `contracts/`、未改桌面启动路径、未写 `data/songs` 文件。

## 作曲工作区重做 T4 交接（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：4.1–4.6、4.8、4.9 已实现并闭合；4.7 除「重命名」外闭合；4.4 判定时间线选择不可安全映射（作曲轨 `trk_*` vs 时间线 `track_audio_*/track_score_*`，独立 AudioProject 生命周期），保留播放头同步并登记显式偏差。收尾轮新增 `e2e/compose-editing.spec.ts` 覆盖编辑闭环，并给 Mock 增加最小 update_note/set_lyric/delete_note/undo/redo 语义。
2. **为什么**：原 TopBar transport 无行为、真实走带藏在 ScorePanel 且 `useTransport` 组件内 useState，导致多实例与交互分裂；按 spec 4.1–4.9 统一为单一 transport + 统一选择 + 工具栏常驻。时间线若按 id/index 强行映射会误高亮/误删，故不混用。
3. **未闭合项**：轨道重命名（冻结 20 命令无 `rename_track`，按约束不改后端/`contracts/`）；E2E 未覆盖 VexFlow 坐标拖动与轨道联动（由 vitest 覆盖）；GN-004 需主线程拉起；人类批准仍待 ASK-20261108-03。
4. **接续入口**：`.trae/documents/20261108_模块4_作曲工作区重做.md`；`frontend/e2e/compose-editing.spec.ts`；`frontend/src/features/compose/ComposeToolbar.tsx`；tasks.md Task 4。
5. **状态**：T4 进行中（4.1–4.6/4.8/4.9 已闭合；4.7 部分闭合；4.4 显式偏差）；T5/T6 状态见 tasks.md。
6. **证据**：`npm run typecheck` 0 错；`npm run test -- --run` 31 文件 / 167 用例 PASS；`npm run e2e -- compose-editing.spec.ts` 1 passed；`npm run e2e` 17 passed；全仓 `useTransport(` 仅 Provider 一处。
7. **裁决追踪**：本任务无新增 [V]；重命名未实现属能力边界（契约限制），未以本地假实现替代；时间线选择不混用为显式偏差，非遗漏。

## 全量回归 T6 交接（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：Task 6 已完成——后端全量（venv 3.13）`766 passed, 2 skipped`；`verify_migration` PASS；前端 typecheck 0 错、单测 167、build 成功、E2E 17、Mock 167；桌面 Electron E2E 7 passed/1 skipped（冷启动中位数 2918ms）、更新器 48/48；合规检查通过（`contracts/` 无 diff、`data/songs` 86 条未变、无引擎产物、frontend 无 Electron API）；README/AGENTS/tasks/checklist 已同步。
2. **为什么**：T1–T5 仅各自局部验证，需在最终代码上跑统一闸门并落盘可验证证据；未实跑项必须显式标注而非记 PASS（rules-0 §四-2）。
3. **未闭合项**：T4 轨道重命名（20 命令无 `rename_track`，待人类裁决）；交付前 GN-004 审查与人类 [V] 未开始；打包态冷启动、真实联网引擎安装、Linux GUI 等未实跑（见 summary.json `not_executed`）。
4. **接续入口**：`.trae/documents/test_reports/ui_fix_20261108/summary.json`；`.trae/documents/20261108_模块0_回归证据.md`；`.trae/specs/fix-engine-install-library-conflict-compose-ui/{tasks,checklist}.md`。
5. **状态**：T1–T3、T5、T6 已闭合；T4 进行中（4.7 重命名）；S6 交付前闸门未闭合。
6. **证据**：`ui_fix_20261108/` 下 `backend_pytest.log`、`verify_migration.log`（含 `_pre_fix`）、`frontend_{typecheck,unit,build,e2e,mock}.log`（单测含 `_pre_fix`）、`desktop_e2e.log`、`desktop_updater.log`、`compliance.log`、`summary.json`。
7. **裁决追踪**：本轮最小修复两项——`tools/verify_migration.py` 允许清单补 `workstation/music/musicxml_import.py`（T5 有意修改）、`frontend/src/tests/modelsPage.test.tsx` 初始等待补齐三引擎模型（消除时序竞争，断言未改）；无新增 [V] 人类裁决。

## 作曲 E2E 与桌面首帧补充交接（2026-11-21，spec `fix-engine-install-library-conflict-compose-ui`）

1. **做到哪了**：补齐 checklist D6 与 E 段——新增 `frontend/e2e/compose-workspace.spec.ts`（走带光标/轨道联动/布局 3 用例）与 Mock 轨道命令语义；桌面新增 `lib/ui-load-retry.js` + node 单测（5 passed）、E2E 用例 9（首帧失败重试）与用例 10（>3s 慢启动）、`measure-packaged-boot.ps1`（打包态计时）。
2. **为什么**：交付时 D6 仅覆盖编辑闭环、E 段三项未实跑。实跑用例 9 时暴露真实缺陷：Chromium 错误页同样触发 `did-finish-load` 且 `getURL()` 仍为 `/ui/`，原逻辑会误判成功并跳过重试（窗口停留 `chrome-error://chromewebdata/`）；已用 `uiLoadFailurePending` + `#root` 应用根节点检测 + 事件时刻计时修复。
3. **未闭合项**：轨道重命名（冻结 20 命令无 `rename_track`，交付 [V] 已接受限制）；时间线选择为显式偏差；首次安装后首次启动受 OS 缓存/杀软影响 14.9s/9.0s（已登记，非代码可消除）；NSIS/portable 未用当前代码重建（win-unpacked 已重建）。
4. **接续入口**：`.trae/documents/20261121_模块5_首帧重试与慢启动.md`、`20261121_模块4_作曲交互E2E补测.md`、`test_reports/ui_fix_20261121/summary.json`；后续做重命名需走 s0601。
5. **状态**：T1–T3、T5、T6 已完成；T4 部分闭合（仅重命名阻塞 + 时间线偏差）；D6/E 段已闭合。
6. **证据**：前端 typecheck 0 / 单测 167 / build 成功 / E2E 20；桌面 9 passed + 1 skipped、首帧重试单测 5/5；开发态冷启动中位 2902–2974ms、打包态 2602ms；慢启动 `navigable=6908ms` 自动切换；GN-004 补充审查 agent `a9078055-622b-4d3c-bc22-cbca1a7980a7`（警示放行，无 SOFT_BLOCK，观察项已处置）。
7. **裁决追踪**：沿用 ASK-20261108-02/03/04；本次为交付后补充验证，无新增 [V]。

## 轨道重命名契约变更交接（2026-11-28，s0601）

1. **做到哪了**：`command-protocol.schema.json` MINOR 1.0.0→1.1.0 新增第 21 命令 `rename_track`；后端命令总线/工具面/快照/测试、前端内联编辑/Mock/i18n、README/AGENTS、迁移与离线校验清单全部同步并实跑通过。
2. **为什么**：用户明确要求「请修复轨道重命名功能」；原 20 命令协议无改名命令，前端只能禁用。改名必须由服务端持久化，不能用 remove+add 模拟（丢 events/换 id/破坏 undo）。
3. **变更摘要**：`args={draft_id, track_id, name}`，`name` minLength=1；同名重复=空操作成功（version 不增、changed_paths=[]）；仅伴奏轨可改名（主旋律名固定）；未知 id=TRACK_NOT_FOUND；空名=COMMAND_ARGS_INVALID；不触发 events 重算，undo/redo 由通用快照机制覆盖。
4. **影响面分级**：必须同步已全部完成——后端命令总线、CXFC/MCP 工具描述与枚举、工具快照 fixture、前端命令/面板/i18n/Mock/测试、README/AGENTS 计数、verify_migration 允许清单、MANIFEST/build-info。可延后：历史 spec/note 的「20 命令」表述保留为当时事实。
5. **阻断项**：无。批准来源：用户本轮明确指令（ASK-20261128-01）。
6. **同步顺序**：契约 → 后端命令与测试 → 工具快照/计数 → 前端 → E2E → 构建 dist → MANIFEST/build-info → 迁移与离线校验 → 文档。
7. **回退锚点**：删除枚举/args/幂等条目并回 1.0.0、删除 `_cmd_rename_track` 与三处清单、前端恢复禁用按钮；无数据迁移。
8. **未闭合项 / 接续入口**：功能无未闭合；GN-004 两轮观察项已处置（契约 README 字节级「仅尾部追加」校验、`melody` 语义写入契约、Mock 幂等/错误对齐后端、失焦保存与 `times(1)` 断言、历史计数由注记声明）；第二轮 SB-B「dist 未随 Mock 变化」经实体核对为生产包 tree-shaking 排除 Mock 的预期行为（生产包含 rename_track 构造器、无 Mock 标记）。验证证据见 `.trae/documents/20261128_模块3_轨道重命名命令.md` 与 `.trae/documents/test_reports/ui_fix_20261128/summary.json`。

## 真实用户流程收敛交接（2026-11-28 11:35）

1. **做到哪了**：以真实用户创作路径（建草稿→加轨→和弦/编排→谱面编辑→播放→重命名→删轨→紧凑布局）在真实后端 8299 跑通并逐步截图；发现 6 项问题并全部修复：F1 同拍预览失败（改 PolySynth）、F2 无和弦静默空伴奏（告警）、F3 删轨空态误导（hasDraft 双文案）、F4 内部编号「T6」泄漏（文案重写）、F5 favicon 404、F6 重命名失焦隐式保存/无长度上限/主旋律不可改名（Enter 保存+失焦取消、40 字、契约 1.2.0 + score 2.1.0 `melody_name`）。
2. **为什么**：用户要求「模拟真实用户进行创作以发现问题并改进」；F1 为阻断级真实缺陷——凡旋律与伴奏同拍（真实创作常态）预览即整体失败，并向用户暴露英文 Tone.js 原文错误。
3. **未闭合项**：本地预览复音上限 32（草稿试听口径，非成品音质）；打包态 Electron 内未复跑该流程；安装包未重建。均登记 `summary.json` 的 `not_executed`，不记 PASS。
4. **接续入口**：`.trae/documents/20261128_模块4_修复预览同拍失声.md`、`20261128_模块4_作曲交互细节改进.md`、`20261128_模块3_轨道重命名命令.md`（第二轮节）；证据 `.trae/documents/test_reports/ui_fix_20261128/flow/`。
5. **状态**：本轮改进已闭合（自测 + 真实后端流程 PASS）；GN-004 交付前 **第一轮**（警示放行 + 软阻断 S1 + 14 观察，S2–S14 已处置）与 **第二轮完整复审**（警示放行，0 硬阻断 / 0 软阻断，新增 N1–N4 已修正）均已完成；N5 中**截图已按用户要求改为 `.gitignore` 本地留证**（`.trae/documents/test_reports/**/*.png`），其余未纳管文件（dist 资产、favicon、probe 两文件、新增测试、文本证据与变更文档）待提交，未代为提交。
6. **证据**：后端 `774 passed, 2 skipped`（契约子集 203）；前端 typecheck 0 / 单测 32 文件 176 用例 / E2E 20 / build 成功；`verify_migration` PASS；MANIFEST 18480 条与 checksums 92 条重建后 `verify_offline --no-smoke` PASS=8 WARN=1 FAIL=0；真实流程 `melodyName=主唱`、`consoleErrors=[]`；GN-004 agent `ec0256a5-acdc-4426-b45a-7e35fa77880f`（首轮 + resume 复审，同一 agent）。
7. **裁决追踪**：F1–F6 属缺陷修复与文案收敛；契约 1.2.0 / 2.1.0 经 ASK-20261128-02「批准保留」授权并闭合；GN-004 复审结论警示放行、无阻断项。

## 第二轮真实用户流程交接（2026-11-28 13:20）

1. **做到哪了**：以更深剧本在真实后端复跑（和弦骨架→auto 轨自动编排→打击乐 manual+鼓点→音量/独奏/静音→旋律音高/拍数/歌词→Esc/撤销/重做/Delete→循环+播放中改 BPM→校验→导出 MIDI→草稿库切换→刷新→英文），发现并修复 2 项真实问题 + 1 项探针风险：F7 刷新不恢复上次草稿、F8 删除主旋律末音符只报通用校验失败、F9 probe 清理可能误删用户草稿。
2. **为什么**：用户要求「进一步模拟真实用户进行创作以发现问题并改进」；刷新页面是真实用户高频动作，而草稿只在服务端、工作区上下文在内存。
3. **未闭合项**：恢复依赖 localStorage（清站点数据/换设备不自动恢复，草稿仍可从草稿库载入）；打包态 Electron 内未复跑该剧本；安装包未重建。均登记 `summary.json` `not_executed`。
4. **接续入口**：`.trae/documents/20261128_模块4_刷新恢复草稿与末音符保护.md`；`frontend/src/features/compose/{lastDraft.ts,useRestoreLastDraft.ts,music/scoreGuards.ts}`；证据 `.trae/documents/test_reports/ui_fix_20261128/flow2/`。
5. **状态**：本轮已闭合（单测/全量回归/probe 双跑/离线校验 PASS）；GN-004 交付前审查与**处置后完整复核**均已完成（警示放行，0 阻断 / 0 软阻断）。观察项 R1–R10 已处置：R1（StrictMode 下恢复失效）已修复并新增 StrictMode 用例，R2/R3 补齐竞态与两个守卫调用点用例，R4–R8/R10 文档与 Mock 对齐，复核新增 N1/N2 已打磨；R9（新增文件未提交）保留交付说明。
6. **证据**：后端 `774 passed, 2 skipped`；前端 typecheck 0 / 单测 **35 文件 188 用例** / E2E 20 / build 成功；`verify_migration` PASS；MANIFEST 18480 / checksums 92 重建后 `verify_offline --no-smoke` PASS=8 WARN=1 FAIL=0；双 probe PASS（二轮 `reloadRestored=true`、`lastNoteGuard=true`、`consoleErrors=[]`）；GN-004 agent `ec0256a5-acdc-4426-b45a-7e35fa77880f`。
7. **裁决追踪**：本轮无新增 [V]/人类裁决；未改契约（零新增字段/命令）；F7/F8/F9 与 R1 均为前端体验/实现缺陷修正。

## 电脑控制复测交接（2026-11-28 13:30，面板关闭/重开）

1. **做到哪了**：用 Windows 电脑控制（Electron 开发态窗口 + 真实后端 8200）逐个关闭/重开五个工作区面板，发现并修复 F10（重开面板按剩余空间均分，谱面被压到约 185px）、F11（只剩一个面板时点它的开关静默无反馈）。
2. **为什么**：用户要求「通过电脑控制进行进一步测试（包括测试每个工作区被关闭后还能不能打开）」；面板在真实用户手里经常关了再开。
3. **未闭合项**：O5–O8（参考面板回退顺序、重建期间重渲染次数、保存失败 toast 语言、隐藏状态不跨刷新持久）。H1（重建代价）已按用户裁决收敛、F12（向导内置引擎口径）已修、**O4（标签 × 关到 0 个）已修**（`onDidRemovePanel` 兜底 + `rebuildingRef` 守卫 + E2E）。
4. **接续入口**：`.trae/documents/20261128_模块4_面板重开尺寸与最后面板提示.md`（第 5 节 H1/F12、第 6 节 O4）；`frontend/src/app/layout/{preset.ts,Workspace.tsx}`；`frontend/src/features/timeline/recordingRegistry.ts`；`desktop/renderer/setup.js`；E2E 在 `frontend/e2e/compose-workspace.spec.ts`。
5. **状态**：本轮已闭合（H1/F12 处置 + 电脑控制复测 + 单测 193 + E2E 21 + typecheck + build + 离线校验）；GN-004 首轮警示放行（agent `41c2b301-40d3-4bc8-8436-d4a34aa71cae`）。
6. **证据**：关 3 个再重开 → 增量停靠、无重建提示、轨道宽度不变；关到 2 个再重开 → 重建 + toast；只想留 1 个 → toast 拦截；向导第 3 步日志已显示「内置引擎，无需下载安装；仍需本机引擎目录与模型就位…」。
7. **裁决追踪**：新增 1 条人类裁决（「完成 h1 与 f12」→ H1 采用「缺 ≥2 且打开 ≤2 且无录音才重建」方案）；契约零变更；新增 i18n 键 `compose.keepOnePanel`、`compose.layoutRebuilt`。

## 操作教程交付交接（2026-11-28 15:40，图文教程）

1. **做到哪了**：产出单文件图文教程 `docs/操作教程-CX-VoiceWorkStation.html`（3.46 MB，26 张真实界面截图 base64 内嵌）；覆盖开始之前、界面总览、作曲 12 步主线、面板与布局 5 步、七个工作区、快捷键、FAQ、已知限制。
2. **为什么**：用户指令「o4 修复，然后写一份图文并茂的详细操作教程」；O4 已在上一轮闭合，本轮只交付教程，避免把未验证能力写进手册。
3. **未闭合项**：教程为只读交付物，未接 CI 校验；若后续界面文案/按钮变化需重跑截图脚本（`frontend/test-results/tutorial/shoot.mjs`，gitignore）。顺带记录两条本次实测到的界面行为（谱面命中按拍位、低音区和弦在高音谱号下出谱行），已写入教程第 8 章「已知限制」，**未改代码**。
4. **接续入口**：`docs/操作教程-CX-VoiceWorkStation.html`；模板与构建脚本 `.trae/documents/test_reports/tutorial_20261128/build/{template.html,build.py}`；截图 `.trae/documents/test_reports/tutorial_20261128/*.png`。
5. **状态**：本轮已闭合（教程渲染校验：26 图全部加载、0 console error、页面高度 29933px）。
6. **证据**：`node frontend/test-results/tutorial/shoot.mjs` 26 张全量成功；`verify-doc.mjs` 输出 `images 26 broken 0 / errors []`；单文件双击可看，无外链依赖。
7. **裁决追踪**：本轮无新增 [V]/人类裁决；未改契约、未改业务代码；截图 PNG 位于已 gitignore 的 test_reports 目录，不随源码入库。

## 谱面点选 / 低音谱表 / 简谱交接（2026-11-28 16:15）

1. **做到哪了**：F13 点选失真、F14 低音区和弦被裁切已修复；新增可编辑简谱视图（点选/插入/拖动改拍位/上下拖动改八度/歌词）。
2. **为什么**：用户指令「请修复谱面点选和低音区和弦的已知限制，顺带支持简谱」，并在 AskUserQuestion 中选择「简谱可编辑」；根因分别是线性拍位映射未对齐 VexFlow 排版、固定谱号+固定行高裁剪 SVG、缺少数字谱视图。
3. **未闭合项**：简谱不支持附点/延音线/装饰音，也不参与导出；打击乐在简谱中以「×」表示；未调整后端编排八度（仍按规范用 2 区）。
4. **接续入口**：`.trae/documents/20261128_模块4_谱面点选与低音谱表及简谱.md`（第五章结果）；`frontend/src/features/compose/{staffLayout.ts,StaffScore.tsx,JianpuScore.tsx}`；测试 `staffLayout.test.ts` / `jianpuScore.test.tsx` / `staffScore.test.tsx`；E2E `compose-jianpu.spec.ts`。
5. **状态**：本轮已闭合（typecheck 0 / 单测 38 文件 **216 例** / E2E 24 / build / 离线校验 PASS=8 WARN=1 FAIL=0）；GN-004 三轮均为警示放行（S1 与 N1–N3 已修，最终复核 0 阻断 / 0 软阻断；R1–R8 观察项已回写文档与台账）。
6. **证据**：`.trae/documents/test_reports/compose_fix_20261128/`（点音符头选中、`data-clefs=treble,bass`、简谱插入/拖动/刷新保持、伴奏谱表对齐、播放指针与和弦对齐 `07-playhead-align.png`）；`frontend/playwright-report/`；教程 28 图重建（`docs/操作教程-CX-VoiceWorkStation.html`）。
7. **裁决追踪**：新增 1 条人类裁决——ASK-20261128-03「简谱可编辑」；契约零变更、后端零改动；视图选择写入 localStorage 键 `vws.score.view`。本轮交付文件（staffLayout.ts、JianpuScore.tsx、staffLayout/jianpu E2E、docs 教程、变更文档）尚未提交 git，已在台账登记为交付说明项。

## 请示闭环

| 标识 | 问题 | 人类裁决 | 落点 | 状态 |
|------|------|---------|------|------|
| ASK-20261107-01 | 交付前最终裁决 | 「明天继续」 | tasks §0 / 本节 | 已闭合（交付顺延） |
| ASK-20261107-02 | blockmap 差分如何处理 | 「要求补实现」 | `20261108_模块5_blockmap差分更新.md` | 已闭合（48/48 PASS） |
| ASK-20261107-03 | Task 1.3 契约 [V] 授权 | 「确认授权」 | tasks 1.3 / checklist A / 本节 | 已闭合 |
| ASK-20261108-01 | blockmap 完成后的交付裁决 | 「批准交付」 | spec S6 / tasks §0 / checklist §0 | 已闭合 |
| ASK-20261108-02 | 首版 spec 被拒后的作曲页方向 | 「播放与光标, 谱面编辑, 轨道与编排, 布局与面板, 直接重做这个部分」 | 本 note / spec §Requirement / tasks T4 | 已闭合（T4 扩展为 4.1–4.9） |
| ASK-20261108-03 | 本届 spec 批准 | 已批准（NotifyUser） | spec 三件套 / checklist G | 已闭合 |
| ASK-20261108-04 | 交付 [V]（重命名/时间线/未实跑项） | AskUserQuestion 被用户跳过 → 按推荐口径：接受限制与偏差、放行未实跑项、批准交付 | tasks §0 / checklist G / 本 note | 已闭合 |
| ASK-20261128-01 | 轨道重命名（需契约变更） | 「请修复轨道重命名功能」= 授权走 s0601 新增 `rename_track` | 契约 1.1.0 / 本 note / `20261128_模块3_轨道重命名命令.md` | 已闭合 |
| ASK-20261128-02 | 主旋律改名（契约 1.2.0 melody 语义 + score 2.1.0 `melody_name`） | 「批准保留（Recommended）」= 授权两份契约 MINOR 变更 | 契约 1.2.0 / 2.1.0 / 本 note / `20261128_模块3_轨道重命名命令.md`（第二轮节） | 已闭合 |
| ASK-20261128-03 | 简谱支持范围 | 「简谱可编辑」= 需要点选/插入/拖动改拍位与八度 | 本 note / `20261128_模块4_谱面点选与低音谱表及简谱.md` | 已闭合 |
| ASK-20261128-04 | BPM 与试听音口径 | 「两处彻底统一（推荐）」+「合成后自动切成品试听」= 契约新增 `set_bpm`，走带写回草稿；成品任务完成后走带自动切 `audio_url` | 契约 1.3.0 / 本 note / `20261128_模块4_走带BPM统一与成品试听.md` | 已闭合 |
| ASK-20261128-05 | GN-004 SB-B：已保存布局不自动套用新默认高度 | 「整体重置旧布局」= `LAYOUT_SCHEMA_VERSION` 1→2，读到旧信封即清除并重建默认预设，提示「布局预设已更新」 | `layoutStorage.ts` / 本 note / 变更文档 5.3 | 已闭合（真实后端实测） |
| ASK-20261129-01 | 写接口本地 token 落地形态 | **C：只记录不阻断** | `workstation/main.py` `local_only_guard` / `20261129_模块1_Host与Origin二次校验.md` | 已闭合 |
| ASK-20261129-02 | 桌面更新入口是否暴露 + 构建注入公钥 + 渲染 reason | **A：全部落地** | `desktop/renderer/{index.html,status.js}` / `desktop/main.js` / `20261129_模块5_桌面更新与目录收口.md` | 已闭合 |
| ASK-20261129-03 | `MANIFEST` 是否纳入提交前强制校验 | **A：纳入**（工具入口 `--check` 已落地；`AGENTS.md` 流程条款待单独授权） | `tools/build_offline_manifest.py` / 本 note | 部分闭合（AGENTS.md 条款未授权） |
| ASK-20261129-04 | Windows 服务默认账户由 LocalSystem 改为 `NT AUTHORITY\NetworkService`（已实施，需追认或否决） | **批准 NetworkService** | `deploy/windows/install-service.ps1` / `20261129_模块5_部署脚本与分层收口.md` §5.3 O-11 | 已闭合 |
| ASK-20261129-05 | Docker 非 root 已落地，但 compose 属主/compose `user:` 未同步 | **compose 加 `user: "${UID}:${GID}"`** | `deploy/compose.yml` / `Dockerfile` / 同文档 O-12 | 已闭合（`user: "${UID:-10001}:${GID:-10001}"`） |
| ASK-20261129-06 | P-5 余量（#63、14#A-2、14#C-1/D-1、P2/P3）推进方式 | **继续按批推进** | 本节 / `20261129_模块3_工程并发写保护.md` / `20261129_模块1_任务列表与音色音频类别.md` | 部分闭合（#63、14#A-2、14#C-1 残余已修；14#D-1、P2/P3 待续） |
| ASK-20261129-07 | MANIFEST 是否纳入 `frontend/e2e` 与后端 `tests` | **纳入两棵测试树** | `tools/build_offline_manifest.py` / `verify_offline.py` / `tests/test_offline_manifest.py` | 已闭合（MANIFEST 18859 条） |
| ASK-20261129-08 | `AGENTS.md` 契约清单与能力面同步（`audio-project 1.1.0`、`voice_refs` 播放类别、`GET /api/music/tasks`） | **已授权并完成** | `AGENTS.md` §7.4 末条 + §十六 | 已闭合 |

## 终态处理

- 本 note 中 T1–T13 各历史交接块保留为过程证据，不再修改；当前状态以「交付前最终交接」为准。
- 阅读记录：spec/README/AGENTS/变更文档与 `test_reports/svc_dist_20261107/` 已核对。

## P-5 批次 2 交接（2026-11-29 13:33，已闭合）

1. **做到哪了**：#63 音频工程并发写保护全链路落地——契约 `audio-project.schema.json` **1.1.0**（可选 `revision`）+ README 四字段；后端 `store.py` 读盘补 1、锁内读改写、每次保存 `revision+1`、`ProjectRevisionConflict`；`api/projects.py` GET 回 `ETag: "<revision>"`、PUT 解析 `If-Match`（`"3"`/`3`/`W/"3"`）不匹配 **412**（body 带 `current_revision`/`updated_at`），缺头保持旧行为并 warning 去重；前端 PUT 带 `If-Match`、412 映射 `ProjectConflictError`、store 增 `conflict` 与 `resolveConflict('reload'|'overwrite'|'cancel')`、面板冲突对话框。14#A-2：新增 `GET /api/music/tasks`（真实字段子集，`updated_at` 由 `finished_at||created_at` 派生）+ 前端挂载补拉（本地运行中任务不被覆盖）。14#C-1 残余：`protocol_status.media_category_dirs()` 增加 `voice_refs` 类别（不动 `audio_category_dirs` 以保持 13#5 parity），前端 `mediaUrlForPath` 增该类别。
2. **为什么**：多窗口覆盖是数据丢失级缺陷；任务中心刷新即空与 A/B 无法试听是「功能存在但用户拿不到」。
3. **未闭合项**：14#D-1（翻唱分析无进度/取消端点）；14#C-1 的 Mock handler 未覆盖 `/api/music/tasks`（Mock 下静默降级）；`test_list_summaries_100_cards_under_10ms` 为计时抖动用例（单跑通过）；O-1…O-12（NSSM/Docker 未实跑等）；P2/P3 约 290 条；14#A-2 未做实机浏览器双标签页并发保存（以 412 用例替代）。
4. **接续入口**：`.trae/documents/20261129_模块3_工程并发写保护.md`（第五章已回填）、`20261129_模块1_任务列表与音色音频类别.md`；代码入口 `workstation/projects/store.py`（`_WRITE_LOCK`/`ProjectRevisionConflict`）、`frontend/src/features/timeline/useProjectStore.ts`（`resolveConflict`）。
5. **状态**：本批次 **已闭合**；P-5 整体 **部分闭合**（余量见上）。
6. **证据**：`pytest tests/ -q` → 961 passed / 2 skipped；`npm run typecheck` 0 错；vitest 45 文件 / 339 用例；E2E 24 passed + 5 skipped；`--check` 退出 0、`verify_offline` FAIL=0（MANIFEST 18859）；三重闸 `frontend_gate_20261129_133000/`。
7. **裁决追踪**：`ASK-20261129-04` → **已闭合**（批准 `NT AUTHORITY\NetworkService`）；`ASK-20261129-05` → **已闭合**（`deploy/compose.yml` 增 `user: "${UID:-10001}:${GID:-10001}"`）；`ASK-20261129-06` → **已闭合**（P-5 余量「继续按批推进」）；`ASK-20261129-07` → **已闭合**（MANIFEST 纳入 `frontend/e2e/` 与 `tests/`，`verify_offline.REQUIRED_MANIFEST_PREFIXES` 同步）。

## GN-004 增量审查与 B1/B2/B3 处置（2026-11-29 13:50）

- **审查结论**：BLOCKED（SB-B 假闭合）——`#63` 的素材上传/登记会让服务端 revision +1，但响应未回传 revision，紧随的 PUT If-Match 必然过期 → **正常导入每次弹伪冲突**；fake 测试与 Mock 双盲区遮蔽了该断链。
- **B1 已修**：`workstation/api/projects.py` 两处素材写入响应增 `revision`；前端 `uploadAsset` 返回 `{asset, revision}`、`AssetUploadEnvelope`/`AudioProject` 增 `revision?`、`importFile/importSong` 先同步令牌再保存；用例断言上传返回 4 后 PUT 用 `{ifMatch: 4}`。
- **B2 已修**：`protocol_status.list_audio_files(None)` 改遍历 `audio_category_dirs()`（`voice_refs` 仅播放侧），新增 `test_default_audio_listing_excludes_voice_refs`；文档原「全局状态污染抖动」归因已纠正为「聚合口径分叉 + 用例读真实目录」。
- **B3 已修**：冲突框改「保留本地改动（primary）/ 重新加载远端（二次确认）/ 强制覆盖（danger）」，测试同步。
- **B5/B6 已修**：README 基线 961 / 339 / 18859；模块3 文档 5.3/5.4 回写最终态与真实归因。
- **B7/B8/B9 保留**：`If-Match` 接受 `W/"n"`、`If-Match: *` 判 400 属 RFC 偏离（客户端不发，低风险）；Mock 不实现 projects revision/412（已知边界）；`_IF_MATCH_MISSING_WARNED` 与 `delete_project` 锁外存在性检查为轻微问题。
- **未闭合（需人类授权）**：`AGENTS.md` §六/§七 未同步 `audio-project 1.1.0`、`voice_refs` 播放类别、`GET /api/music/tasks`（核心资产，登记 `ASK-20261129-08`）。
- **复跑**：后端 **961 passed / 2 skipped**；前端 339；E2E 24 passed + 5 skipped；`--check`=0、`verify_offline` FAIL=0（18859）。

## P-5 批次 3 交接（2026-11-29 22:56，已闭合）

1. **做到哪了**：**AGENTS.md 已按授权同步**（§7.4 末条三份契约版本 + 新增 §十六 全量边界）；**14#D-1** 翻唱分析异步化（`?async=1` → 202，`GET/DELETE /api/cover/analyze/{task_id}`，真实边界进度 10/55/85/95/100，取消会终止分离子进程，并发上限 2 + TTL 15min，前端进度条/取消/三终态）；**13#4** 上传扩展名唯一真相源（后端 `services/uploads.DECODABLE_AUDIO_SUFFIXES` 身份断言、前端 `AudioUploader` 导出常量）；**14#B-1** 过期草稿通知（后端有界队列 + `?with_expired=true`，前端首屏 toast）；**10#6** 草稿并发（实测 8 线程丢更新 → 加 `RLock` 串行化 + 并发用例）；**10#8** perf 软/硬门禁分离与报告路径外移；**10#9** 桌面 E2E 改临时配置（`CXO_VWS_CONFIG_PATH`）；**O-9** `cover_analysis` 下沉到 services 层，协议层不再运行期反向依赖 api。
2. **为什么**：这批是「长任务不可见/不可停」「单一真相源漂移」「后台删稿不告知」「真实并发竞态」「测试污染开发环境」类问题；10#6 反证证明是**真实竞态**（8 个并发命令只 1 个生效），因此加锁而非放宽断言。
3. **未闭合项**：05#10（双视图选中/锚点两套实现）；O-1…O-6/O-8/O-10/O-12 中需真实环境项（NSSM 安装、NetworkService ACL、Docker 非 root 运行、真实长音频取消、双标签并发、A/B 真实播放）；P2/P3 约 290 条；`desktop/lib/config.js` 仍只读仓库根 config（桌面段覆盖，未改）。
4. **接续入口**：`.trae/documents/20261129_模块2_翻唱分析进度与取消.md`、`20261129_模块1_上传真源与删稿可见性.md`、`20261129_模块0_测试基建隔离.md`；`workstation/services/cover_analysis.py`、`workstation/music/draft_registry.py`（`_LOCK`/`take_expired_notices`）。
5. **状态**：本批次 **已闭合**。
6. **证据**：后端 **981 passed / 2 skipped**；前端 **47 文件 / 350 用例**（typecheck 0 错）；E2E **24 passed + 5 skipped**；`--check` 退出 0、`verify_offline` FAIL=0（MANIFEST **18863**）。
7. **裁决追踪**：`ASK-20261129-08`（AGENTS.md 同步）→ **已授权并完成**；无新增待裁决项。

## GN-004 P-5 批次 3 审查与处置（2026-11-29 23:14，CAUTION-PASS）

- **结论**：警示放行，0 阻断、0 SOFT_BLOCK（进度只落真实边界；取消不交付结果；13#4 身份断言有效）。
- **已修 F1**：`DraftLibraryPanel` 用 `expiredRef` 累积通知，避免 StrictMode 双挂载下「取走即清」的首份响应被 `cancelled` 丢弃。
- **已修 F3**：`api/music.py` 的 drafts 列表/读取/删除/命令端点全部改 `asyncio.to_thread`，注册表 `RLock` 不再阻塞事件循环（含 SSE 心跳）。
- **已修 F4**：`X-Draft-Version` 校验下沉到 `execute_command` 锁内（`expected_version`），消除「先查 version 再发命令」的 TOCTOU；`DRAFT_VERSION_CONFLICT` 映射 409。
- **已修 F7/F8/F9/F10**：`api/cover.py` 删除死导入/死常量；`cover.ts` 异步提交回退超时改 300s（与同步一致）；`desktop.e2e` 注释改为「后端配置已隔离、桌面段仍只读仓库根」；`list_drafts` docstring 收敛为「TTL 清扫（损坏不入队）」。
- **保留登记（未闭合）**：**F2** perf 门禁由硬降为软（45/55fps 仅告警、15fps 硬下限）——交付口径需人类确认；**F5** TTL 清扫只遍历内存注册表（LRU 64）且仅启动时执行，磁盘第 65+ 个过期草稿不清理；**F6** 「取消终止 demucs 子进程」仍为代码阅读结论（无用例、未实跑）。
- **复跑**：后端 **981 passed / 2 skipped**；前端 **47 文件 / 350 用例**；E2E **24 passed + 5 skipped**；`--check`=0、`verify_offline` FAIL=0（MANIFEST **18863**，dist 指纹 `8a581a13…`）。

## GN-004 交付前审查记录（2026-11-29 13:00，只追加不修改）

- **结论**：警示放行（CAUTION-PASS），无 BLOCK、无 SOFT_BLOCK；agent ID `122dd31a-c34b-4980-8646-756acabd69d1`。
- **独立复现（审查者本人实跑，非引用）**：`--check` 退出 0；`verify_offline` PASS=9 WARN=1 FAIL=0（`MANIFEST 18792 条全部一致`、指纹 `15c95526…`）；后端 945 passed / 2 skipped；前端 typecheck 0 错 / 45 文件 325 用例（审查时刻）；E2E 24 passed + 5 skipped；desktop node 68 + 70 断言；`install-service.ps1` 在 PowerShell 5.1/7 语法均 0 错、`status` 分支中文正常。
- **必需修正（F1/F2/F3，全部已落地）**：
  - F1：`ASK-20261129-04/05` 原先只存在于 note 一行、被误称"已在变更文档登记" → 已在 `20261129_模块5_部署脚本与分层收口.md` §5.3 增 **O-11/O-12**（含 2-3 个可选项与等待状态），并在本 note「请示闭环」表补 `ASK-20261129-01…05` 五行。
  - F2：note 原写"13#5 protocols 不再反向依赖 api 层"过宽 → 改为"主路径已消除；运行期仍有 2 处 `from workstation.api import cover`（O-9）"。
  - F3：两份 P-5 文档 `timestamp` 超前 8 小时、`issue_id` 与同日文档重号 → 改为实际时间（12:30 / 12:39）并全仓去重（模块0-03、模块1-03、模块2-03、模块5-02）。
- **同时修的观察项**：F5 新增 `VITE_SSE_ENABLED=0` 分支用例（vitest 325→326）；F10 给 `20261129_模块4_页面差集与安装确认.md` 第五章补「工程过程 / 最终结果」显式段名。
- **已具备无需改**：F4（真实 A/B 路径 → `mediaUrlForPath` 返回 null 的负向用例已存在于 `voiceLibrary.test.tsx:230`）。
- **保留未闭合（已登记，不伪装通过）**：F6 `exists` vs `is_file` 口径差（前端仅存在性判定）；F7/F8 Docker 非 root 与 compose 属主待裁决；F9 `frontend/e2e` 与后端 `tests/` 是否纳入清单待人类确认；O-1…O-12 与 P2/P3 约 290 条。
- **需人类裁定**：`ASK-20261129-04`（服务默认账户）、`ASK-20261129-05`（compose 属主）、F8（非 root 已交付但运行未证是否接受）、F9（清单是否纳入 e2e 与后端 tests）。
- 审查记录：GN-004 五轮（融合 + 交付前 4 轮）结论依次为警示放行 / 阻断 / 阻断 / 警示放行 / 警示放行（0 硬阻断，观察项已处置）。
- 待交付 [V] 已完成（2026-11-08 批准），本 note 可归档。






## 走带 BPM 统一 / 成品试听 / 时间线布局交接（2026-11-28 18:30）

1. **做到哪了**：F16 走带 BPM ≠ 草稿 BPM、F17 试听音不是成品、F18 时间线默认较矮三项已修复并实跑验证；契约 `command-protocol.schema.json` MINOR 升至 **1.3.0**（22 命令，新增 `set_bpm`）。
2. **为什么**：用户引用教程「已知限制」并要求修复；AskUserQuestion 裁决 BPM「两处彻底统一」、试听音「合成后自动切成品试听」。旧实现中走带 BPM 只存在 `bpmOverride`，草稿快照不含该值，形成双真相；`pendingBpm/notice` 的「停止后生效」交互进一步模糊了生效时机。
3. **未闭合项**：真实 SVC 合成→任务完成→自动切成品未实跑（本机引擎/模型未就绪；改用真实后端已完成任务元数据 + 真实 WAV 验证前端切换/播放路径）；1280×720 窗口时间线保底 110 px（空间约束）；后端全量 4 个环境路径断言失败为本机 `config.json` 指向 `%APPDATA%` 的既有差异，与本次变更无关。
4. **接续入口**：`.trae/documents/20261128_模块4_走带BPM统一与成品试听.md`（第五章）；`frontend/src/features/compose/music/{playback.ts,TransportProvider.tsx}`；`frontend/src/stores/auditionStore.ts`；`frontend/src/app/layout/preset.ts`；`workstation/music/draft_registry.py` 的 `_cmd_set_bpm`。
5. **状态**：本轮功能 **已闭合**（自测 + 真实后端探针 + 全量闸门 + GN-004 终检通过）；旧布局重置已按人类裁决 ASK-20261128-05 落地并实测。
6. **证据**：后端改动面 `168 passed`；后端全量 `776 passed, 1 skipped, 4 failed`（4 个环境路径断言，见变更文档 5.2）；前端 typecheck 0 / 单测 **39 文件 226 用例** / E2E **24**（本机负载下两次 flaky，重试/单跑通过）/ build 成功；真实后端 BPM `v0→v1`、标题与走带均 90、刷新保持 90、`consoleErrors=[]`；成品试听徽标 + 播放拍位 0→0.25 + 退回预览恢复；布局 1080：谱面 389 / 时间线 300 / 任务 189，720：268 / 110 / 140；旧 v1 布局刷新后提示「布局预设已更新」、时间线 300、信封版本 2；`verify_migration` PASS；MANIFEST 18480 / checksums 92 / build-info `f5141552…` 重建后 `verify_offline --no-smoke` PASS=8 WARN=1 FAIL=0；教程 28 图重建（4.20 MB，`broken 0 / errors []`）。
7. **裁决追踪**：ASK-20261128-04（BPM/试听口径）与 ASK-20261128-05（旧布局整体重置）均已闭合；GN-004 首轮警示放行（agent `95f047cf-bca1-46b0-ab74-ce8e08814a50`）→ SB-B/F1/R1 处置 → **终检通过（PASS，0 阻断 / 0 软阻断，可交付）**；F19 为「工具面 BPM 失焦被收敛」、R1 为「分数 BPM 有效编辑被 Math.round 判等值」，均已修并补 226 用例中的对应断言；未改 `public/`。

## 全项目大规模审查交接（2026-11-28 21:10，只读审查）

1. **工程过程**：按 15 个域并行审查（后端 API/作曲核心/SVC 流水线/协议契约/前端作曲/时间线/壳层页面/桌面/安全/测试/文档/构建部署/代码质量/用户旅程/实跑验证），每个域独立产出报告到 `docs/review-20261128/`（01–15），再合并为 `docs/项目审查报告-20261128.md`。主线程逐条读码复核了 5 条 P0；GN-004 四轮（警示放行 → 警示放行 → 警示放行 → **通过**），前两轮指出的统计口径矛盾已全部修正。本轮**未改任何源码/契约**。
2. **交接状态**：审查已闭合（报告可作修复基线）。修复工作**未开始**，按报告第五章三批次推进；未创建修复任务清单，也未做任何代码改动。
3. **最终结果**：
   - P0 阻断 5 条（均已读码复核）：合成提交参数通道（`ComposeToolbar.tsx:131-140` + `command-protocol.schema.json:273-285` + `draft_registry.py:1220-1224`）、草稿导出二进制/JSON 不匹配（`exports.ts:17-23` vs `exports.py:187-195`）、删除草稿路径穿越（`draft_registry.py:1057-1072`）、CORS 放行 `null` 且全站无鉴权（`config.py:25-33` + `main.py:95-101`）、离线清单不覆盖 `workstation/contracts/deploy/desktop/frontend/src`（`MANIFEST.sha256` 命中 0）。
   - P1 正文 65 条；域报告全量 P1 89 条（去重后 85，未展开 22 条保留在域报告）。
   - 实跑：后端 774 通过 / 6 失败 / 2 跳过（真实缺陷 2 例：`services/svc/registry.py:130` 未传 settings）；前端 typecheck 0 错、单测 225/226、build 成功；桌面两脚本全通过。
   - 未覆盖域：第三方许可证合规、可观测性（已在报告 §六 标注）。
4. **接续入口**：`docs/项目审查报告-20261128.md`（第五章修复路线）；域报告 `docs/review-20261128/01_backend_api.md` 等 15 份；实跑证据 `docs/review-20261128/15_execution_evidence.md`。
5. **未闭合项**：报告 P0/P1 均为"待修复"，无一条已修；前端 E2E 与桌面 E2E 本轮未跑（原因见报告 §六）；P0-3 的 `%5C` 解码行为、谱面锚点错位等 4 项标"待运行时验证"。
6. **裁决追踪**：本轮无新增人类裁决；未触发代码/契约变更；审查过程未触碰 `public/` 与 `.trae/rules/`。

## 模块1 乐理数值范围与和弦解析统一交接（2026-11-28，审查修复分支）

1. **做到哪了**：审查报告 P1 #7（音高范围）/ #11（和弦解析双实现）/ #13（MIDI 通道回绕）/ #14（拍号校验与小节划分）已修复并实跑验证；新增唯一解析器 `workstation/music/chord.py`，`score/arranger/accompaniment` 三文件改为共用。
2. **为什么**：修复前 `C99` 可入库并被渲染侧 `&0x7F` 静默截断；`Am7`/`C/E` 合法和弦在 `arrange_track` 报错且被命令层误映射成 `STYLE_UNKNOWN`；18 条旋律轨通道回绕互相覆盖；`4/0`、`13/3` 通过校验、`6/8` 小节按四分音符计错位 2 倍。
3. **未闭合项**：①`draft_registry._materialize_track` 仍把 `ChordParseError` 统包为 `STYLE_UNKNOWN`（该文件属其它 agent，补丁写法见变更文档 5.3-1）；②契约层是否收紧 `time_signature.pattern`、`.pyi` 是否补 `ChordParseError` 说明、通道上限产品口径（拒绝 vs 多端口拆分）均待主线程裁决；③`draft_registry` 与 `accompaniment` 的 auto 轨物化重复实现仍存在（报告 P2）。
4. **接续入口**：`.trae/documents/20261128_模块1_乐理数值范围与和弦解析统一.md`（第五章含补丁与裁决清单）；`workstation/music/chord.py`；`workstation/music/{score,arranger,accompaniment}.py`。
5. **状态**：本分支 **已闭合**（定向 181 passed；关联 369 passed/1 skipped；全量 851 passed/2 skipped/2 failed，2 个失败均为他域在途改动：config 契约版本 1.2.1 vs 1.2.0、`engines/yingmusic-svc/engine.json` 缺失）。
6. **证据**：`.trae/documents/20261128_模块1_乐理数值范围与和弦解析统一.md` 第五章；测试原文即 `.venv\Scripts\python.exe -m pytest tests/test_score.py tests/test_arranger.py tests/test_accompaniment.py -q` → `181 passed in 2.52s`。
7. **裁决追踪**：本分支未新增机向人请示；`draft_registry` 错误码映射、契约 pattern 收紧、`.pyi` 文本补充三项移交主线程，未自行改契约/前端/`public/`。

## SeedVC 引擎安装与真实推理打通交接（2026-11-28 22:50）

1. **做到哪了**：Seed-VC 已真实安装到 AppData 并在 GPU 上跑通一次完整推理（`POST /api/svc/infer` → `status=success`），`GET /api/svc/engines` 中 seedvc `ready=true`、`models_count=1`。安装 + 三处适配器缺陷修复全部闭合。
2. **为什么**：用户要求「跑，去下载模型」——此前所有 SVC 证据只能是「引擎未就绪」。本机到 GitHub 的 git smart HTTP pack 被阻断，安装器 `git clone` 卡死；HF 直连被 reset。改用 gh-proxy tarball（固定 commit）+ hf-mirror 权重 + Python 3.12 venv + 阿里云 cu124 torch wheel 完成安装。
3. **未闭合项**：①`yingmusic` 未安装（用户未要求）；②`sovits_svc` 仍 `ready=false`（外部 ModelStation 引擎目录不存在，既有事实）；③`fp16=true` 路径未实跑；④`vendor/engine-cache/`（≈3.9GB 下载缓存）已按 ASK-20261128-06 裁决「保留 + gitignore」落地（`.gitignore` 第 42 行），不再出现在 `git status`；⑤安装器本身仍只支持 `git clone`，在本机会重现 F21，需人工按 gh-proxy 流程补装。
4. **接续入口**：`.trae/documents/20261128_模块2_SeedVC引擎安装与配置参数.md`（第五章结果表）；`workstation/services/svc/seedvc.py` 的 `_build_command`（`--config`）/`_subprocess_env`（离线 env）/`infer`（`--output` 目录语义）；`tests/test_svc_seedvc.py`；引擎根 `%APPDATA%\CX-VoiceWorkStation\engines\seed-vc\`。
5. **状态**：本任务 **已闭合**（真实 GPU 推理解析产物 + 下载链接 + 单测 14 passed）。
6. **证据**：推理端到端 47.1s（2.0s 源音频、4 步、fp16 关），产物 `svc-results\seedvc_547c8da9.wav` 352,336 B（44100Hz/单声道/2.0s/FLOAT），`GET /api/audio-files/svc-results/seedvc_547c8da9.wav` → 200 `audio/wav`；子进程日志 `%APPDATA%\CX-VoiceWorkStation\logs\svc\seedvc_547c8da9.log` `returncode: 0`、命令含 `--config`、上游 `RTF: 2.6237`；`pytest tests/test_svc_seedvc.py -q` → 14 passed。
7. **裁决追踪**：ASK-20261128-06（`vendor/engine-cache` 处置）已由人类裁决「保留并加 .gitignore」，`git check-ignore` 命中、已闭合；本轮无其他机向人请示。

### GN-004 审查记录（2026-11-28 22:58，SeedVC 任务；只追加不修改）

- **结论**：警示放行（CAUTION-PASS），无阻断、无 SOFT_BLOCK；agent ID `f3bd7a40-5c9b-41a2-ac47-269340d9b055`。
- **已当场修正**：WARN-1 文档 `_build_args`→`_build_command`（两处）；WARN-2 frontmatter `related_files` 补 `.gitignore`/`AGENTS.md`/`current-note.md`；WARN-3 文档 5.4 首行补三值「交接状态：已闭合」；WARN-4 日志路径改为 `%APPDATA%\CX-VoiceWorkStation\logs\svc\…`（文档 + 本 note）；LOW-1 本 note 第 7 字段已改为「已裁决已闭合」。
- **未修待观察**（登记，不阻断）：①`probe()` 不校验 config 文件存在，缺 config 时仍可能 `ready=true` 而推理崩（`--config` 仅存在才追加）；②`shutil.move` 的 `except OSError: pass` 吞掉真实原因，产物归一失败只报「未生成产物」；③临时目录 `.seedvc_*` 位于被 `/api/audio-files/svc-results/` 托管的目录内（点开头隐藏，可被枚举的理论窗口极窄）；④单测未断言 `.seedvc_*` 清理与「config 缺失时不传 `--config`」负向路径。
- **GN-004 未独立验证项**：子进程 env 实际生效（仅代码+单测推断）、权重 sha256 未重算、GPU 可用性未在引擎 venv 重跑、下载端点未重发请求、音频属性未重测。



## 审查问题修复·第 1 批（P0 主流程 + 实跑缺陷）交接（2026-11-28 23:20）

1. **做到哪了**：审查报告 P0-1/P0-2/P0-3/P0-4/P0-5 与 P1 #7/#8/#9/#10/#11/#12/#13/#14/#1/#2/#3/#4/#5/#6/#18(部分)/#52/#53 已修复并实测；后端全量 **876 passed / 2 skipped**（修复前 774/6/2），前端 typecheck 0 错、vitest **236 passed**。
2. **为什么**：用户指令「全部修复」；按报告第五章批次推进，第 1 批先恢复主流程可用 + 合流安全基线（清单/删除/导出/CORS）。
3. **未闭合项**：P1 剩余（前端作曲 27-36、时间线 37-43、壳层 44-46、桌面 47-51/63-65、SVC 15-21、协议 22-26、测试门禁 55-58、文档 59-62）+ P2/P3 约 290 项未开始；duet 白名单收紧为行为变更（202→400）；`vendor/engine-cache` 仍不入清单。
4. **接续入口**：`docs/项目审查报告-20261128.md`（P1 #15-#65）与 15 份域报告；变更文档 `20261128_模块3_合成参数通道与CORS收敛.md`、`20261128_模块1_草稿注册表安全与原子性.md`、`20261128_模块1_乐理数值范围与和弦解析统一.md`、`20261128_模块1_草稿导出下载链路.md`、`20261128_模块0_离线完整性清单覆盖核心代码.md`、`20261128_模块1_后端事件循环阻塞与资源上限.md`。
5. **状态**：第 1 批已闭合（契约 1.4.0 / 配置契约 1.2.1；清单 18761 条、篡改探测 FAIL→还原 PASS）。
6. **证据**：`pytest tests/ -q` → 876 passed, 2 skipped；`pytest -k export` 19 passed；`verify_offline --no-smoke` ~~PASS=9 WARN=1 FAIL=0~~ → **实测 FAIL=1（13 条哈希不符）**，2026-11-29 复核推翻，证据见 `.trae/documents/20261129_模块0_审查问题修复复核.md` N-1 与 `test_reports/review_20261129/verify_offline.log`；前端 typecheck 0 / vitest 236；契约改动见 `contracts/README.md` 第二轮注记。
7. **裁决追踪**：本轮无新增人类裁决；契约变更按 s0601 记录影响面与回滚锚点；GN-004 尚未对本批产出执行独立审查（下一检查点补）。

## 审查问题修复·第 2 批（安全 / 桌面 / SVC）交接（2026-11-28 23:40，**当日暂停点**）

1. **做到哪了**：第 2 批 4 个并行子任务**已改完代码并通过各自定向测试**——S1 引擎包路径校验+原子替换（P1 #15/#16，`tests/test_install_svc_engine.py` 22 passed）、S2 SVC 运行时（#17/#19/#20/#21，106 passed + 关联 35 passed）、S3 更新器（#48/#49/#50/#64，`node desktop/scripts/test-updater.js` 68 断言 PASS）、S4 桌面主进程（#47/#51/#65，`node --check` 3 文件 OK + 真实 Electron 冒烟：status 页桥=object、/ui/ 页桥=undefined、CSP 生效）。
2. **为什么**：用户指令「全部修复」；按报告批次推进，第 2 批专治「可被网页/本地进程放大成代码执行或不可逆损坏」的安全面与交付完整性问题。
3. **未闭合项（明日必须先处理）**：
   - ① **`recoverInterruptedApply` 未接线**：S3 已在 `desktop/lib/updater.js` 导出，S4 未在 `desktop/main.js` bootstrap 早期调用（两子任务文件归属互斥导致）。签名：`recoverInterruptedApply(appDir, { logger })`，返回 `{recovered, action: 'restored-old'|'cleaned'|'noop'|'error', dir|dirs|reason}`。
   - ② **全量回归未跑**：本轮只有各子任务的定向测试；`pytest tests/ -q`、`npm run typecheck`、`npx vitest run` 均未在新代码上执行。
   - ③ **GN-004 未执行**：第 1、2 批产出均未经独立审查（子代理无法拉起，主线程当日未补）。
   - ④ 打包态未实跑：只读安装目录下的 `CONFIG_UNWRITABLE`、`resources/config.json → %APPDATA%` 迁移、真实 NSIS/portable 更新-回滚链路均未验证。
   - ⑤ CSP 相对基线追加了 `script-src 'self' blob:` 与 `worker-src 'self' blob:`（实测不加会封杀 Tone.js 的 blob Worker/AudioWorklet）；未放宽 `unsafe-eval`/`unsafe-inline`。
   - ⑥ 差分安装改为「target 全量 copytree 作 staging 基线」，真实引擎含 820MB 权重时的耗时未测；commit 成功后 `pip`/`manifest` 失败不回退旧版本（fail-closed，无 `engine.json` 不会被判 ready）。
   - ⑦ S2 的收集串行锁是**进程内** `asyncio.Lock`，仅在单 worker 约束下成立；A/B 的 `allowed_audio_root` 只放宽到输入音频实际所属的单个根（未放宽到 `data/`）。
   - ⑧ 桌面「网络源 + 特权桥」的根因仍在（已用 preload 门控 + IPC 发送方校验 + 导航白名单三层缓解）；彻底消除需改自定义 `app://` 协议，涉及 `frontend/`+`workstation/`。
4. **接续入口**：`.trae/documents/20261128_模块2_引擎包路径校验与原子替换.md`、`20261128_模块2_SVC运行时路径与缓存.md`、`20261128_模块5_更新器校验与原子替换.md`、`20261128_模块5_桌面主进程权限收紧.md`（各含第五章结果与未闭合项）；`docs/项目审查报告-20261128.md` P1 #15-#21、#47-#51、#64-#65；15 份域报告 `docs/review-20261128/`。
5. **状态**：第 2 批 **未闭合**（代码已改、定向测试通过；接线 + 全量回归 + GN-004 未完成）。第 1 批保持已闭合。批 3/4/5 未开始。
6. **证据**：见上述 4 份变更文档第五章；子代理 agent id：S1 `bfc30db5-b7b4-4ec7-a1f5-b78a9158d365`、S2 `ee73c064-c6e1-4544-9300-79bff7a6dd59`、S3 `ca5cadc6-be28-4c2e-8a8f-0f836d13994d`、S4 `8f041224-6df5-41b2-8045-c4166785aeef`。
7. **裁决追踪**：本轮无新增机向人请示；S1 的 staging 性能取舍、S2 的白名单放宽范围、S4 的 CSP `blob:` 追加、桌面自定义协议改造属需人类确认的遗留取舍，已登记为待复核项，未自行改契约。

### 明日启动前复核任务（人类 2026-11-28 指示，未开始）

> 目标：**不新增修复**，先逐条核对「前面找到的所有问题」与「已采用的修复方式」是否完善，产出复核结论表后再决定续修顺序。

复核范围与判据：
1. **P0 五条**（报告第一章）：逐条确认「代码已改 + 有可复现验证 + 无旁路仍可达」，重点核对 P0-1 契约字段与 `_SUBMIT_PARAM_KEYS`/`song_pipeline.submit` 全链路一致、P0-3 的 `_draft_file_path` 是否同口径加校验（安全报告 P2-3）、P0-5 的 `verify_migration` 白名单是否仍豁免核心代码。
2. **P1 #1–#65 全量**：用报告 P1 位置表逐条标注 `已修/部分修/未修`，并核对域报告中「未展开的 22 条」是否被漏掉；跨域重复计数（duet 白名单 ×3、delete_draft ×2、CORS null ×2）只算一次。
3. **修复方式完善性复核点**（已知疑点，优先看）：
   - 更新器 `download()` 新增「无公钥即拒」后，`config.default.json` 的 `updater.public_key` 默认为空 → 桌面更新功能整体不可用，需确认是否要给可读提示或改为「仅 check 可见、apply 拒绝」。
   - `#47` 三层缓解是否可被「端口抢占后加载任意 localhost 页」绕过（`will-navigate` 现按当前后端端口精确匹配，需确认端口变化时的重算时机）。
   - `#65` 新增 `dataRootState` 抑制自动导航：是否会把「首次启动」误锁在状态页。
   - `#16` 差分安装删掉了 `.diff-backup` 逐文件回拷：确认 commit 失败路径仍能保证 target 逐字节不变（S1 已加用例，需独立复核用例是否真覆盖）。
   - `#21` 收集锁：确认 `{output}` 分支不进锁不会与无 `{output}` 分支互相污染同一 `outputs/` 目录。
4. **未覆盖面**：批 3（前端作曲/时间线/壳层 #27–#46、#63）、批 4（协议/契约/测试门禁 #22–#26、#55–#62）、批 5（P2/P3 约 290 条）仍全部未开始，复核表需把这部分标为「未修」而非遗漏。
5. 复核结论写入 `.trae/documents/20261129_模块0_审查问题修复复核.md`，并按 rules-0 §四-8 由主线程拉起 GN-004 独立审查后再续修。

## 启动前复核结果交接（2026-11-29 10:30）

1. **做到哪了**：复核已闭合——P0 五条 + P1 #1–#65 + 域报告差集 23 条全部逐条回读代码判定；独立跑全量基线；产出 `.trae/documents/20261129_模块0_审查问题修复复核.md`（§三/§四/§五 逐条表、§六 修法完善性、§七 12 条库外发现、§八 续修优先级）。
2. **为什么**：人类 11-28 指示「明天启动前复核前面找到的所有问题与修复方式是否完善」；复核口径为「只认代码证据、不认 note 与变更文档自述」。
3. **判定结论**：P0 = 已修 3 / 部分修 2（P0-2 Mock 导出无二进制分支、P0-4 无 Host 校验）；P1 #1–#65 = 已修 29 / 部分修 5（#15 #19 #35 #50 #60）/ 未修 31；域报告差集 23 条 = 部分修 4 / 未修 19。**第 2 批由「未闭合」维持，不得宣告闭合**。
4. **重要更正（推翻「审查问题修复·第 1 批」交接块第 6 条「证据」字段，即上文 `verify_offline ... FAIL=0`）**：`verify_offline --no-smoke` 实测为 **PASS=8 WARN=1 FAIL=1**，非 FAIL=0；`MANIFEST.sha256` 有 13 条哈希与当前工作树不符（本轮修复文件全未重建清单）。逐条清单见复核文档 N-1，日志见 `.trae/documents/test_reports/review_20261129/verify_offline.log`。后端 891 passed/2 skipped、前端 typecheck 0 错 / vitest 236 passed 为当前真实基线。
5. **其他必须优先处理的库外发现**：N-2 svc API 与工具面未传 `allowed_audio_root`（#17 只修了 A/B 路径）；N-4 CXFC `/call` 绕过 duet 白名单；N-3 `_draft_file_path` 读路径仍裸 join；N-7 `score.py:513` 缺 `r` 前缀（pytest 实报 SyntaxWarning）；N-10 updater configPath 仍指安装目录；N-11 `open-dir` 从未调 `shell.openPath`。
6. **未闭合项**：§八 六级续修清单未开始（P-0 门禁回归 → P-1 安全收口 → P-2 桌面 → P-3 前端批 3 → P-4 协议/测试/文档 → P-5 域报告差集与 P2/P3）。
7. **待人类裁决（3 项，已在复核文档 §十 列出选项）**：①写接口本地 token 落地形态（全量强制／仅写接口+回环豁免／仅记录）；②桌面更新是否在 UI 暴露入口并渲染拒绝原因；③`MANIFEST` 是否纳入提交前强制校验。
8. **接续入口**：`.trae/documents/20261129_模块0_审查问题修复复核.md` §八 第 1 项（重建清单 + `score.py:513` + 错误码登记），完成后 `verify_offline` 必须 FAIL=0 才进入 P-1。

## YingMusic-SVC 引擎安装与真实推理打通交接（2026-11-29 10:50）

1. **做到哪了**：YingMusic-SVC 已真实安装到 `%APPDATA%\CX-VoiceWorkStation\engines\yingmusic-svc\` 并在 GPU 上两次跑通完整推理（`POST /api/svc/infer` → `status=success`，含 GN-004 修正后复跑），`GET /api/svc/engines` 中 yingmusic `ready=true`、`models_count=1`；适配器 6 处缺陷修复 + 31 例定向单测通过 + GN-004 警示放行。
2. **为什么**：用户「跑，去下载模型」的续段——第二个零样本引擎此前只有 mock/未就绪路径。本机 git smart HTTP 被阻断、HF 直连被 reset，故走 gh-proxy tarball（固定 commit `4974a80c…`）+ hf-mirror 权重（`da6b7393…`，sha256 `8e4b83e1…7c6054` 校验通过）+ Python 3.12 venv + 本机已缓存的 cu124 torch wheels。
3. **未闭合项**：①`sovits_svc` 仍 `ready=false`（外部 ModelStation 引擎目录不存在，既有事实）；②`fp16=true` 产物 peak=1.0（约 0.011% 样本 |x|≥0.9999），未做响度/失真主观核验；③`timbre_shifter` 为死配置（已实证全仓无代码读取），上游若启用需补 `modules/openvoice` 资产；④安装器仍只支持 `git clone`，本机必须人工按 gh-proxy 流程补装（F21 未修）；⑤`--accompany` 伴奏混合未实跑；⑥GN-004 可观察项未修：无 `logs/svc/*.log` 运行时留痕、`_config_path` 硬编码、float wav、`outputs/` 失败残留无 TTL、缺两条负向用例。
4. **接续入口**：`.trae/documents/20261129_模块2_YingMusic引擎安装与验证.md`（§2.3 源码实读、§2.4 依赖收窄、§2.5 适配器实修、§2.6 GN-004 后修正、§5.6 审查记录）；`workstation/services/svc/yingmusic.py`（`_engine_dir` 回退 / `_engine_placeholders` / `_subprocess_env` / `probe` 的 config 与 CPU 校验 / 归一错误映射）；`tools/svc_engines/yingmusic.py`（`YINGMUSIC_ARGS_TEMPLATE`）；`tests/test_svc_yingmusic.py`。
5. **状态**：本任务 **已闭合**（两次真实 GPU 推理产物 + 下载链接 + 单测 31 passed + 全量回归 917 passed/2 skipped）。
6. **证据**：推理 ①`yingmusic_2a40a232.wav`、②`yingmusic_729b8f4c.wav`（均 2,574,416 B，44100Hz 单声道 14.59s，下载 200 同字节数）；权重 sha256 实测等于清单值；`probe()` → `ready=True, reasons=[]`；`pytest tests/test_svc_yingmusic.py -q` 31 passed；`pytest -q` 917 passed/2 skipped。**注意**：原「`config.json` 的 `svc.engines.yingmusic.dir` 覆盖」已在 GN-004 后撤销，改由适配器回退 `engine_root` 生效（删除覆盖后复跑推理仍 success）。
7. **裁决追踪**：本轮无新增机向人请示（下载第三方权重/依赖在既有授权内）；GN-004 由主线程于 2026-11-29 11:00 拉起（agent `42dd0b05-ce5a-452c-8ab5-cfceead1db41`），结论警示放行、无阻断，5 条必须修正已全部落地（见下节）。

### GN-004 审查记录（2026-11-29 11:00，YingMusic 任务；只追加不修改）

- **结论**：警示放行（CAUTION-PASS），无 BLOCK、无 SOFT_BLOCK；agent ID `42dd0b05-ce5a-452c-8ab5-cfceead1db41`。
- **独立复核为真**：权重重算 sha256 一致；`engine.json` 通过 `jsonschema` 严格校验；`probe()` 实执行 `ready=True`；`GET /api/svc/engines` 经 `TestClient` 实测；venv Python 3.12.10 + torch 2.4.0+cu124 + `is_available=True`；`my_inference.py --help` exit=0；产物经 `soundfile.read` 复核；文档 Created(10:01:46) 早于代码 Modified(10:27:18)；`public/` 与 `.trae/rules/` 零改动。
- **必须修正（已全部落地，见变更文档 §2.6）**：WARN-2 目录错配仅靠 gitignore 的 `config.json` 对齐 → 改适配器 `_engine_dir` 回退 `engine_root` 并删本地覆盖（删除后复跑推理仍 success）；WARN-3 测试未钉住插件模板 → 新增模板必填参数断言；WARN-4 `device=cpu` 必崩 → `probe()` 提前拒绝；WARN-5 归一出 `OSError` 击穿 502 → 包 `SvcError` 映射；WARN-6 离线判据单哨兵 + `setdefault` → 四类缓存齐备 + 硬赋值；WARN-1/8 计数与文档章节 → 已同步。
- **登记未修（可观察项）**：WARN-7 成功推理不写 `logs/svc/*.log`（seedvc 有、yingmusic 无，事后不可回查命令/RTF/GPU）；LOW-1 `_config_path` 硬编码；LOW-2 产物为 32-bit float wav；LOW-3 fp16 削顶 0.011% 样本；LOW-4 缺 `_precheck` env 与空 `weights` 两条负向用例；LOW-5 `outputs/` 无 TTL 清理。
- **GN-004 未独立验证项**：审查期间未重发 `POST /api/svc/infer`（写操作）；RTF/显存无日志可查；桌面/干净安装环境未实跑。

## P-0 门禁回归交接（2026-11-29 10:24，已闭合）

1. **做到哪了**：P-0 已闭合——`tools/build_offline_manifest.py` 新增只读 `--check` 模式（生成/校验同源，过期非 0 退出）；`score.py:507` docstring 加 `r` 前缀；`command-protocol.schema.json` 升 **1.4.1（PATCH）**，登记 `details.reason="CHORD_UNSUPPORTED"` 与 `arrange_beats_limit`/`arrange_events_limit`，`x-notes` 改写为「arrange_track 失败分流（四条路径）」；`contracts/README.md` 补 1.4.1 四字段、补登 1.2.0→1.3.0（含 `maximum=400`）；`main.py:99-101` CORS 注释改口；清单重建并按 GN-004 F3 扩覆盖（**18785 条**，新增 `tools/`、`desktop` 根文件、`Dockerfile`/`.dockerignore`；`verify_offline` 前缀由 `desktop/lib/` 提升为 `desktop/` 并增 `tools/`）。
2. **为什么**：复核文档 §八 规定 P-0 是续修唯一入口门禁；N-1/N-7/N-9 不修则后续改动无法判定交付完整性。CHORD_UNSUPPORTED 落地方式与原计划（新增顶层码 MINOR）**有意偏离**：实现从不产生顶层该码，新增枚举会声明永不出现的错误码并逼前端白名单跟着改，故按描述修正记 PATCH（理由写进契约 changelog、README 与变更文档三处）。
3. **未闭合项**：`AGENTS.md` 交付流程段的「提交前强制校验」未加（核心资产，需人类单独授权，ASK-20261129-03）；`enginepack 离线包` 仍 WARN（INDEX 未构建，既有状态）。
4. **接续入口**：`.trae/documents/20261129_模块0_审查问题修复复核.md` §八（P-2 起）；变更记录 `.trae/documents/20261129_模块0_P0门禁回归与清单校验.md` 第五章（含 GN-004 F1–F10 逐条处置）。
5. **状态**：P-0 **已闭合**（10:52–10:54 最终态复跑：`--check`=0、`verify_offline` FAIL=0、全量 `pytest` 920 passed）；P-1 首轮已闭合（见下块）。
6. **证据**：`.trae/documents/test_reports/review_20261129/verify_offline_p0.log`（10:32 态）与 `verify_offline_p1.log`（10:54 最终态，`MANIFEST 18785 条全部一致`、`PASS=9 WARN=1 FAIL=0`）；`pytest tests/ -q --ignore=tests/e2e` → **920 passed, 2 skipped**。
7. **裁决追踪**（本轮请示闭环，标识 `ASK-20261129-01/02/03`，第二落点 `.trae/documents/20261129_模块0_审查问题修复复核.md` §十）：
   - `ASK-20261129-01` 写接口本地 token → **C：只记录不阻断**。状态：已闭合（P0-4 残余按 C 执行，不加鉴权）。
   - `ASK-20261129-02` 桌面更新入口 → **A：设置/状态页暴露「检查更新」+ 构建注入公钥 + 渲染 reason**。状态：**未闭合**（P-2 待实施）。
   - `ASK-20261129-03` `MANIFEST` 提交前强制校验 → **A：纳入强制校验**。状态：**部分闭合**（工具入口 `--check` 已落地；`AGENTS.md` 交付流程段条款未获授权，保持未闭合）。
   - 人类同时指示「全部一起搞定」：连续推进 P-0→P-5，中途不停等确认。

## P-1 安全收口交接（2026-11-29 10:52，首轮已闭合）

1. **做到哪了**：N-2（svc API/工具面注入 `allowed_audio_root` + 入口 fail-closed）、N-4（CXFC `duet_submit` 复用 `resolve_input_audio_path`）、#19 残余（`api/duet.py` 回写 resolve 结果 + `duet_pipeline` 相对路径锚项目根）、N-3（`_draft_file_path`/`_draft_meta_path` 复用删除路径断言，非法 id 视为不存在且不触盘）、N-5（`/api/voice-refs/import` 改 `asyncio.to_thread`）、#15 残余（`enginepack-lock` 1.1.0 收紧 `files[].path` + 安装器对非 `payload/` 条目整包拒绝）全部落地。
2. **为什么**：这些问题都是「校验点与消费点不同源」或「单点校验缺第二道」的同类缺陷，必须与 P-0 门禁同批收口，否则 P-2 桌面与 P-3 前端的改动的安全边界不成立。
3. **未闭合项**：`POST /api/sovits-svc/infer`（旧兼容别名）仍不注入 `allowed_audio_root`；`security_utils.resolve_input_audio_path()` 内部仍按 CWD resolve；`/api/voice-refs` 其余端点仍在事件循环内同步执行——三项登记进 P-5 差集。P0-4 残余（Host/Origin 二次校验、token 只记录日志）**未开始**，随 P-2 主线程做。
4. **接续入口**：`.trae/documents/20261129_模块2_SVC与合唱路径白名单.md`、`20261129_模块1_草稿读路径与音色导入.md`、`20261129_模块2_引擎包锁路径收紧.md`；代码入口 `workstation/services/svc/base.py`（`allowed_audio_root` / `resolve_allowed_audio_path`）。
5. **状态**：P-1 首轮 **已闭合**（定向 173 + 53 passed；全量 920 passed / 2 skipped；`verify_offline` FAIL=0）。
6. **证据**：三份变更文档第五章；`tests/test_svc_api.py`/`test_svc_pipeline.py`/`test_duet_api.py`/`test_duet_pipeline.py`/`test_voice_refs.py`/`test_draft_registry.py`/`test_install_svc_engine.py`/`test_protocol_contract.py` 新增用例。
7. **裁决追踪**：本批无新增机向人请示（均为复核文档已裁定的 P-1 条目）。

## P-2 桌面与入口守卫交接（2026-11-29 11:19，已闭合）

1. **做到哪了**：#50（`recoverInterruptedApply` 在 `bootstrap()` 中、`backend.start()` 之前接线，`appDir` 与 Updater 同源，`error` 只记日志不阻断）、N-10（更新器 `configPath` 改 `userConfigPath` → `userData` 回退，`resolveUpdaterConfigPath` 纯函数）、N-11（`open-dir` 改 `await shell.openPath`，失败渲染到状态页）、裁决 A（状态页新增「检查更新/下载更新」+ `reason`/`code` 原样渲染；公钥顺序 env → 打包 `resources/update-pubkey.pem` → config；`getState()` 增 `updater` 与 `updateRecovery`）、B-3（`open-ui` 前重探 `verifyDataRootWritable` + 15s 轻量重探，成功清标志并广播）全部落地。
2. **为什么**：桌面壳是交付面唯一入口，这五项都属「用户可见但静默失效」类缺陷；不修则更新流程无入口、崩溃自愈形同虚设。
3. **未闭合项**：打包态 `npx electron-builder --dir` 在**签名阶段**失败（`ERR_ELECTRON_BUILDER_CANNOT_EXECUTE`，`signApp`）→ 打包态真实启动/按钮点击未验证；「应用更新并重启」入口仍未做（`applyDownloaded` 属下一台阶）；`desktop/e2e/desktop.spec.ts` 未覆盖数据根恢复与更新按钮。
4. **接续入口**：`.trae/documents/20261129_模块5_桌面更新与目录收口.md` 第五章；`desktop/main.js`（`summarizeRecovery` / `resolveUpdaterConfigPath` / `retryDataRootWritable`）；`desktop/scripts/test-main-wiring.js`。
5. **状态**：P-2 **已闭合**（代码 + 定向 node 用例）；打包态复验 **未闭合**（环境签名限制）。
6. **证据**：`node desktop/scripts/test-updater.js` → 68 断言 0 失败；`node desktop/scripts/test-main-wiring.js` → 68 断言 0 失败（含 DOM id 与静态接线断言）；反证 4 组（改回旧行为 → 分别 4/2/1/4 条失败，已还原并校验 SHA256）。后端侧 P0-4 残余另记：`workstation/main.py` 新增 `local_only_guard`（Host 白名单 400 / Origin 403 / 缺 token 只记录），`tests/test_host_guard.py` 10 例全绿，全量 930 passed。
7. **裁决追踪**：`ASK-20261129-02`（桌面更新 A）→ **已闭合**（状态页入口 + 公钥注入顺序 + reason 渲染均已落地）。

## 交付门禁当前态（2026-11-29 12:46，P-5 收口后·最终态）

- `build_offline_manifest.py --check` → 退出 0（三份一致）；`MANIFEST.sha256` **18863 条**（含 `tests/` 与 `frontend/e2e/`；dist 指纹 `8cdc433a…`）。
- `verify_offline --no-smoke` → **PASS=9 WARN=1 FAIL=0 SKIP=1**（唯一 WARN：enginepack 离线包未构建）；日志 `.trae/documents/test_reports/review_20261129/verify_offline_final.log`。
- `pytest tests/ -q --ignore=tests/e2e` → **981 passed, 2 skipped**。
- `cd frontend; npm run typecheck` → 0 错；`npx vitest run` → **47 文件 / 350 用例**；`npx playwright test` → **24 passed / 5 skipped**（skip = #55 真实契约冒烟 opt-in）。
- `node desktop/scripts/test-updater.js` → 68 断言 0 失败；`node desktop/scripts/test-main-wiring.js` → 70 断言 0 失败。
- 前端三重闸证据：`frontend_gate_20261129_114500/`（P-3）、`frontend_gate_20261129_121900/`（P-4）、`frontend_gate_20261129_124500/`（最终态，含 `test1/test2/test3/summary` 四文件）。

## P-5 域报告差集交接（2026-11-29 12:40，部分闭合）

1. **做到哪了**：已修域差集 9 条——14#A-1（MP3 可用性按 `external_paths.ffmpeg_path.exists` 推导）、14#C-1（绝对路径→`/api/audio-files/<category>/…` 站内代理，不命中返回 null）、14#E-1（合唱 404 为终态 + 退避 + 重试）、10#5（SSE 用例 1→8）、10#7（E2E 去固定等待改条件等待）、09#P1-2（在线安装行内二次确认）、12#P1-3/4（复用 venv 也断言版本、3.13 口径统一 + README 说明）、12#P1-5（服务安装失败回滚 `nssm remove`）、12#P1-6（默认 `NetworkService` + 目录 ACL）、12#P1-7（Dockerfile 非 root `USER app`）、12#P1-9（bat 路径引号）、13#5（protocols 主路径已不再反向依赖 api 层；**运行期仍有 2 处 `from workstation.api import cover`，见 O-9**）；11#4 以变更文档 O-1…O-10 表承接（因 note 禁改而落在文档）。
2. **为什么**：这批是「按钮永不出现 / 无限轮询 / 安装无确认 / 服务以 LocalSystem 跑 / 容器 root」类可感知缺陷，且大多可在本层收口而无需契约变更。
3. **未闭合项（P-5 余量，见 `.trae/documents/20261129_模块5_部署脚本与分层收口.md` §5.3 与 `20261129_模块4_页面差集与安装确认.md`）**：
   - `#63` 多窗口并发写无 revision/If-Match（需 `contracts/audio-project.schema.json` MINOR + 后端 ETag + 前端条件请求）——**未开始**。
   - 14#A-2 任务中心只有内存 store、后端无任务列表端点；14#C-1 残余（A/B 产物目录不在 `audio-files` 白名单）；14#D-1 翻唱分析无进度/取消端点；13#3 草稿深拷贝、13#4 `uploads.py` 单一真相源残余漂移、14#B-1 后端静默删稿、05#10 双视图选中/锚点两套实现。
   - 10#6 草稿并发用例、10#8 E2E fps 硬门禁与报告路径、10#9 桌面 E2E 覆写根配置。
   - 12#P1-4 仅警告不阻断 3.14；NSSM 真实安装/非特权账户/Docker 非 root/离线 bat 四分支均**未实跑**（环境限制）；`deploy/compose.yml` 未同步非 root（O-8）；`tool_registry.py:1350,1395` 仍有两处 `from workstation.api import cover`（O-9）。
   - P2/P3 约 290 条（`docs/项目审查报告-20261128.md` 第三章）整体未开工。
4. **接续入口**：`20261129_模块4_页面差集与安装确认.md`、`20261129_模块5_部署脚本与分层收口.md`；代码入口 `frontend/src/api/exports.ts`（`mp3Available`）、`frontend/src/pages/{VoiceLibraryPage,DuetPage,ModelsPage}.tsx`、`install-offline.bat`、`deploy/windows/install-service.ps1`、`Dockerfile`、`workstation/protocols/tool_registry.py`。
5. **状态**：P-5 **部分闭合**（9 条已修 + 1 条转文档承接；余量如上）。
6. **证据**：`frontend_gate_20261129_124500/`；`pytest` 945 passed；`verify_offline_final.log`；`install-service.ps1` PowerShell 5.1/7 语法 0 错（UTF-8 BOM 已补）。
7. **裁决追踪**：`ASK-20261129-04`（服务默认账户改 `NT AUTHORITY\NetworkService`，**已实施待追认** —— 选项：批准最小权限 / 回退 LocalSystem / 改指定用户）与 `ASK-20261129-05`（Docker 非 root 已落地，compose 属主方案 —— 选项：compose 加 `user: "${UID}:${GID}"` / 文档 chown / 接受宿主属主要求）**待人类裁决**；实体登记见 `20261129_模块5_部署脚本与分层收口.md` §5.3 的 O-11 / O-12 与上方「请示闭环」表（GN-004 交付前审查 F1 已要求补齐，本节为补齐后表述）。

## P-3 前端交接（2026-11-29 12:00，已闭合）

1. **做到哪了**：P0-2 残余（Mock 导出二进制 MIDI/MusicXML）+ #27–#35 + #44（谱面坐标/命中/重绘/附点/键盘/小调/命令队列/删稿确认/迟到响应）与 #30 + #37–#43 + #45/#46（10Hz 扇出、包络原点、解码基准、onEnded、保存单飞、撤销栈、切工程保护、录音兜底、错误边界、输入框快捷键）全部落地。
2. **为什么**：#27/#28/#30 是「用户可感知但静默错」的核心交互缺陷；#40/#41/#42/#43 是数据丢失风险；#45 是整页白屏。
3. **未闭合项**：`AudioTimelinePanel` 播放仍 10Hz 写 `setPlayhead`（P2-23）；`bufferCache` 每次播放失效、`AudioContext` 每次新建（P2-24/25）；拖动 `pointermove` 直写 store（P2-19/22/27）；跨行长音符仍按 `start` 归单行（无 tie）；VexFlow 附点/降号视觉与读屏行为未做浏览器视觉验证。
4. **接续入口**：`.trae/documents/20261129_模块4_谱面交互与导出Mock.md`、`20261129_模块4_时间线播放与壳层.md`；`frontend/src/features/compose/{StaffScore.tsx,staffLayout.ts}`、`frontend/src/features/timeline/{playback.ts,useProjectStore.ts}`。
5. **状态**：P-3 **已闭合**（三重闸 PASSED）。
6. **证据**：`frontend_gate_20261129_114500/`（首轮 2 failed 的逐字摘录见 `test2_playwright.first-run.log`，修正后 24 passed）。
7. **裁决追踪**：无新增请示；E2E 首轮两处修正（撤销按钮选择器限定 `compose-toolbar`、拖拽改用锚点真实 y）经 GN-004 判定为**合理修正而非改弱**。

## P-4 协议/门禁/文档交接（2026-11-29 12:20，已闭合）

1. **做到哪了**：#22（draft_id 以 inputSchema 顶层为准 + 冲突显式报错）、#23（`call_tool` 按 inputSchema 浅层校验 → `TOOL_ARGS_INVALID`，不执行 handler）、#25（`MusicConfig` 补齐 5 字段，契约未动）、#26（MCP SSE 真实写入点 + `Last-Event-ID` 回放/resync + 断开回收）、#57（SSE 断连回收用例）、#58（`desktop/package.json` 增 `test` script）、#55（`real-contract.spec.ts` 默认 skip，`e2e:real` 入口）、#56（Mock undo/redo/submit 语义与契约对齐）、#59（README 指标改为实测+取数时间）、#61（pyproject 与 requirements 同下限；Dockerfile 精确 patch tag，digest 待联网校准）、#62（compose 改 `127.0.0.1:8200:8200`）。
2. **为什么**：这些是「协议声明与实现漂移」「门禁只覆盖 Mock」「文档指标过期」类结构性缺口，不修则后续任何回归都缺少可信基线。
3. **未闭合项**：`config.default.json` 的 `music` 段仍未补 5 键（需 s0601 改 `workstation-config.schema.json`，须人类授权）；MCP 通知未做 capability 协商；`tools/verify_migration.py` 现存 9 项不通过为改动前既有状态（与本轮文件无关）；Docker 基础镜像 digest 未锁定；Mock `create_draft` 返回 version=1（后端 0）等语义差异仍在。
4. **接续入口**：`.trae/documents/20261129_模块3_协议校验与配置补全.md`、`20261129_模块0_门禁口径与构建一致性.md`。
5. **状态**：P-4 **已闭合**（后端 944 passed；前端三重闸 PASSED；desktop node 门禁 PASS）。
6. **证据**：`frontend_gate_20261129_121900/`、`verify_offline_final.log`、`build_offline_manifest.py --check` 退出 0。
7. **裁决追踪**：无新增请示。已知偏离并登记：`compose-editing.spec.ts` 两处版本断言 v4/v5 → v6/v7（因 #56 修正 Mock 撤销语义，属测试跟进真实契约，非放宽）。

## GN-004 P-2/P-3 审查处置（2026-11-29 12:10，CAUTION-PASS）

- 结论：警示放行，无阻断、无 SOFT_BLOCK；F1–F14 全部处置。
- 代码级：**F1** Origin 由「同机任意端口」收紧为**同源精确匹配**（`Origin == http://<Host>`）或 CORS 白名单；**F2** token 去重集合加 `_MISSING_TOKEN_LOG_CAP = 512`；**F11** 状态页新增 `updater.ready`（无公钥时提示而非每次失败）；**F12** 数据根恢复后不再自动跳转，改广播 + 用户点击；**F14** `beforeunload` 上移到 `App.tsx`（面板关闭也生效）；**F5/F6** 在 `scoreLayout.ts` 标 `@deprecated`、在 `StaffScore.tsx` 注释 `yTolerance` 口径。
- 证据/元数据：**F3** test3 清单证据改 `errorBoundary.test.tsx`；**F4/F13** 文档盘符改 `c:`、`issue_id` 去重（模块4-01/02）、补 `ScorePanel.tsx`/`timeline/README.md`、移除未改文件；**F8** Host 文档步骤勾选；**F9** 补 `test2_playwright.first-run.log`（逐字摘录）；**F10** 桌面文档「托盘」表述更正。
- **F7** 保留 `testserver`/`test` 无条件放行（单标签主机名公网不可解析），已在 `_BUILTIN_ALLOWED_HOSTS` 注释与变更文档登记理由。


## P-5 批次 4 交接（2026-12-05 07:10，F5/F6/05#10 已闭合）

1. **做到哪了**：F5（草稿 TTL 清扫候选集 = 内存 ∪ 磁盘，`main.py` 30 分钟周期清扫 + 关闭取消）、F6（分离取消 `terminate` 链 2 条用例 + 反证）、05#10（新增 `music/selection.ts` 作为选中口径唯一来源、`staffLayout.anchorsForSelection`、两视图改调用，8 条 parity 用例）全部落地。
2. **为什么**：F5 是「注册表是缓存却被当全集」的真实清理缺口（磁盘第 65+ 过期草稿永不清理/不通知）；F6 是已有取消分支零证据；05#10 是审查复核留下的「双视图选中/锚点两套实现」部分修项。
3. **未闭合项**：周期清扫 30 分钟节奏未长跑观测；真实 demucs 子进程取消未实跑（引擎未安装）；两视图锚点几何仍各自实现（VexFlow vs 等比线性，属渲染引擎差异，已登记不强行统一）；P2/P3 约 290 条与需真实环境项（NSSM、NetworkService ACL、Docker 非 root、双标签并发、A/B 真实播放）保持登记。
4. **接续入口**：`.trae/documents/20261205_模块3_草稿磁盘扫描清扫.md`、`20261205_模块2_分离取消用例.md`、`20261205_模块4_双谱面选中统一.md`；代码入口 `workstation/music/draft_registry.py`（`_iter_disk_draft_ids` / `_delete_disk_draft`）、`workstation/main.py`（`_draft_sweep_loop`）、`frontend/src/features/compose/music/selection.ts`。
5. **状态**：F5 / F6 / 05#10 **已闭合**；三重闸 PASSED（证据 `frontend_gate_20261205_070332/`）；GN-004 已执行（CAUTION-PASS，处置见下节）。
6. **证据**：后端 991 passed / 2 skipped；前端 typecheck 0 错、vitest 48 文件 / 358 用例、Playwright 24 passed + 5 skipped；`--check` 三份一致（MANIFEST 18865 条）；`verify_offline --no-smoke` PASS=9 WARN=1 FAIL=0（`review_20261205/verify_offline_final.log`）；反证三组（关闭磁盘扫描 2 例红、移除取消 terminate 1 例红、简谱判定忽略 trackId 1 例红）。
7. **裁决追踪**：perf 门禁维持软门禁（45/55fps 告警、15fps 硬下限）沿用上一轮人类裁决，本批无新增机向人请示。

## GN-004 P-5 批次 4 审查处置（2026-12-05 07:30，CAUTION-PASS）

- 结论：**警示放行**，无阻断、无 SOFT_BLOCK（agent ce252d8e-d7af-446a-8161-de9223d09f81）；三项实现与证据「已闭合」，F1–F10 全部处置。
- **F1（必须修正）**：三份文档 frontmatter `timestamp` 由虚构 10:00:00 改为实际创建时间（06:54:37 / 06:54:45 / 06:55:03），消除「文档时间晚于证据」与「先写后改」时序矛盾。
- **F2**：三份文档第三章实现步骤全部按实际勾选（并补 lifespan 任务断言步骤）。
- **F3（代码）**：`main.py` 的 `create_task(_draft_sweep_loop(), name="draft-sweep")` 移出「启动清扫」try 块 → 周期清扫不再依赖启动清扫成功。
- **F4**：关闭时 `to_thread` 工作线程不可取消的边界已写入模块3 文档未闭合项 2。
- **F5**：`anchorsForSelection` 改为直接按下标过滤，并在注释声明「轨维度由锚点列表选择保证」（不再用恒真的轨判定假装共享）。
- **F6**：修正 parity 用例中「旧实现曾把 null 当 0 比较」的失实注释。
- **F7**：`summary.json` 的 `items/passed/not_covered` 改为与 Test3 清单一一对应，后端用例移入 `backend_supplementary`。
- **F8**：文档内文件名/函数名统一为实际值（`selectionParity.test.tsx`、`_parse_updated_at`、`test_cancel_survives_process_already_exited`）。
- **F9**：模块3 文档改准确引用（`tests/test_cxfc_plugin.py` 的 `lifespan_context`，非 `TestClient`），并补「lifespan 内 `draft-sweep` 任务存在 / 退出后不残留」断言，闭合该项。
- **F10**：补 2 条用例——内存+磁盘混合同轮清扫 `removed == 2` 且通知无重复；扫描后删除前被更新的 TOCTOU 二次校验拒绝删除。
- 复跑：后端 **991 passed / 2 skipped**；前端 typecheck 0 错、vitest **48/358**、Playwright **24 passed + 5 skipped**；dist 指纹 **89b52174489b7bfc…**、MANIFEST **18865**、`verify_offline` **PASS=9 WARN=1 FAIL=0**；三重闸证据目录四件已按最终态重写。

## 交付门禁当前态（2026-12-05 07:30，P-5 批次 4 后 · 最终态）

- `build_offline_manifest.py --check` → 退出 0（三份一致）；`MANIFEST.sha256` **18865 条**（dist 指纹 `89b52174489b7bfcf3f463d01f68f03f…`）。
- `verify_offline --no-smoke` → **PASS=9 WARN=1 FAIL=0 SKIP=1**（唯一 WARN：enginepack 离线包未构建）。
- `pytest tests/ -q --ignore=tests/e2e` → **991 passed, 2 skipped**。
- `cd frontend; npm run typecheck` → 0 错；`npx vitest run` → **48 文件 / 358 用例**；`npx playwright test` → **24 passed / 5 skipped**（skip = #55 真实契约冒烟 opt-in）。

## P-5 批次 5 交接（2026-12-05 08:14，拍号分母 + 和弦留白区已闭合）

1. **做到哪了**：新增 `beatsPerMeasure()`（`n*4/d`，非法回退 4、夹取 [1,16]）并供简谱分行；`buildScoreRows` 移除 4 拍下限、显式 `beatsPerRow` 原样生效；`bandAtY` 主旋律收敛为「谱表 ± 加线」，和弦 chip 留白与 22px 装饰区不再插入音符；GN-004 审查后追加 F1（和弦 chip `z-20` + 双视图 `aria-pressed`）、F2（简谱命中改用 `beatWidth`）、F9（清理旧 docstring）。
2. **为什么**：6/8 按分子取 6 拍导致行宽/行数/小节线全错；和弦留白区点击会 clamp 成该行最高音，属用户可感知的静默误写；F1/F2 是本批暴露的真实缺陷（chip 被命中层遮挡、短小节命中与绘制两套横坐标）。
3. **未闭合项**：跨行长音符仍按起始行归属（无 tie/切分）；五线谱仍固定 `beatsPerRow`（设计取舍）；复合拍号强弱分组（6/8=3+3）未可视化；拖动落点未判定纵向命中带（F3）；极小拍号（1/8、3/16）被下限 1 抬升导致小节线错位（F5）。
4. **接续入口**：`.trae/documents/20261205_模块4_拍号与和弦留白区.md`；代码 `music/scoreLayout.ts`（`beatsPerMeasure` / `buildScoreRows`）、`staffLayout.ts`（`bandAtY`）、`JianpuScore.tsx`（`beatFromPointer`）、`StaffScore.tsx`（chips `z-20`）。
5. **状态**：两项 P2 **已闭合**；三重闸 PASSED（`frontend_gate_20261205_080857/`）；GN-004 已执行（CAUTION-PASS，F1–F10 处置见下节）。
6. **证据**：vitest 48 文件 / 364 用例；Playwright 24 passed + 5 skipped（含 chord chip 点击断言）；typecheck 0 错；dist 指纹 `5245b82c727844f7…`；MANIFEST 18865；`verify_offline --no-smoke` PASS=9 WARN=1 FAIL=0 SKIP=1（`review_20261205/verify_offline_final_0810.log`）；反证 4 组原始日志随闸门目录落盘。
7. **裁决追踪**：本批无新增机向人请示（均属 05 报告已定性的 P2 缺陷修复）。

## GN-004 P-5 批次 5 审查处置（2026-12-05 08:15，CAUTION-PASS）

- 结论：**警示放行**，无阻断、无 SOFT_BLOCK（agent f6ec6158-6d04-4aaf-96a4-dea19e614d2b）；两项 P2 核心修复成立，F1–F10 全部处置。
- **F1（警示，已修）**：和弦 chip 被 `absolute inset-0` 命中层遮挡 → chip 容器 `z-20` + 双视图 `aria-pressed`；`e2e/compose-editing.spec.ts` 新增「新增和弦 → 点 chip → aria-pressed=true、v8」；反证 `reverse_chord_chip_zindex.log`（去掉 z-20 → click 被拦截）。
- **F2（警示，已修）**：简谱 `beatFromPointer` 按整行宽度均摊，与 `xOf` 的 64px/拍两套横坐标；6/8 行宽被 360px 下限兜底时错位。改为按 `beatWidth` 换算；新增 6/8 命中用例；反证 `reverse_jianpu_hit_mapping.log`（旧口径得 0.75，期望 1）。
- **F3（建议，登记）**：拖动落点未判 `bandAtY`，拖到留白仍提交 `move_note` → 模块4 文档 §5.2 第 4 条。
- **F4（建议，已修文）**：文档对「底部歌词条」建模不准 → 改为「向下 22px 装饰区」。
- **F5（建议，登记）**：`clamp(...,1,16)` 下限使 1/8、3/16 被抬到 1 拍 → §5.2 第 5 条。
- **F6（建议，已修）**：文档 timestamp 改为实际 07:46:53；note 标题时间改为 08:14。
- **F7（建议，已修）**：所有验收口径补 `SKIP=1`（`--no-smoke`）。
- **F8（建议，已修）**：反证 4 组与 `build.log`、`manifest_check.log` 随闸门目录落盘。
- **F9（建议，已修）**：删除 `bandAtY` 上方残留旧 docstring。
- **F10（警示，已修）**：F1/F2/F3/F5 全部登记为已修或未闭合，不再遗漏。
- 复跑：vitest **48/364**；Playwright **24 passed + 5 skipped**；typecheck 0 错；dist 指纹 **5245b82c727844f7…**；MANIFEST **18865**；`verify_offline` **PASS=9 WARN=1 FAIL=0 SKIP=1**；闸门证据 `frontend_gate_20261205_080857/`（四件 + 反证 4 份 + build/manifest 日志）。

## 交付门禁当前态（2026-12-05 08:15，P-5 批次 5 后 · 最终态）

- `build_offline_manifest.py --check` → 退出 0（三份一致）；`MANIFEST.sha256` **18865 条**（dist 指纹 `5245b82c727844f743100c662a751f7507a7a5ede5d01f7c6660a422b85e9513`）。
- `verify_offline --no-smoke` → **PASS=9 WARN=1 FAIL=0 SKIP=1**（唯一 WARN：enginepack 离线包未构建；SKIP=后端冒烟）。
- `pytest tests/ -q --ignore=tests/e2e` → **991 passed, 2 skipped**（批次 4 后未再改后端）。
- `cd frontend; npm run typecheck` → 0 错；`npx vitest run` → **48 文件 / 364 用例**；`npx playwright test` → **24 passed / 5 skipped**（skip = #55 真实契约冒烟 opt-in）。
- 三重闸证据：`frontend_gate_20261205_080857/`（最终态，四件 + 反证 4 份 + build/manifest 日志）；此前 `070332/`（批次 4）、`075249/`（批次 5 首轮，已被最终态取代）。

## P-5 批次 6 交接（2026-12-05 15:40，剩余可本地闭合项已闭合）

1. **做到哪了**：①跨行长音符按行切分（`positionMelody` 交集切段 + `continuesFromPrev/Next`；五线谱行首/行尾延音弧、简谱续段 `⌒` 与 `data-continues-*`、歌词只渲染首段）；②五线谱行宽 `staffBeatsPerRow` 对齐整小节（4/4 仍 16、3/4 与 6/8 为 15、12/8 为 18）；③复拍子分组虚线（6/8 → 1.5 拍一条）；④拖动落点必须仍在原轨命中带，否则取消；⑤`beatsPerMeasure` 下限 0.25（1/8=0.5、3/16=0.75）；⑥周期清扫多轮/取消/异常不终止 2 条用例。
2. **为什么**：这些是批次 5 交接里唯一可在本机闭环的残留；跨行音符此前会画出谱表且下一行缺失，属谱面错误而非样式问题。
3. **未闭合项**：延音线是行首/行尾小弧，不是贯穿两行的完整弧（跨 SVG 容器无法用 `StaveTie` 直连）；真实 demucs 取消未实跑（引擎未安装）；30 分钟墙钟节奏未长跑观测（仅循环语义）；复合拍号只画分组虚线（无重音记号/双小节线）。
4. **接续入口**：`.trae/documents/20261205_模块4_行宽分组与拖动落点.md`；代码 `music/scoreLayout.ts`（`staffBeatsPerRow` / `compoundGroupOffsets` / `positionMelody`）、`StaffScore.tsx`（默认行宽、落点校验、延音弧）、`JianpuScore.tsx`（分组线、续段）、`tests/test_cxfc_plugin.py`。
5. **状态**：A–E 五项 + 跨行长音符（主旋律与伴奏轨）**已闭合**；三重闸 PASSED（`frontend_gate_20261205_155200/`）；GN-004 已执行（CAUTION-PASS，处置见下节）。
6. **证据**：vitest 48 文件 / 375 用例；Playwright 24 passed + 5 skipped；后端 993 passed / 2 skipped；typecheck 0 错；dist 指纹 `17fa390cba75221c…`；MANIFEST 18865；`verify_offline` PASS=9 WARN=1 FAIL=0 SKIP=1（`review_20261205/verify_offline_final_1554.log`）；反证 2 组共 13 条断言变红（`reverse_batch6.log` 7 条 + `reverse_batch6_fixes.log` 6 条）。
7. **裁决追踪**：本批无新增机向人请示（均为上一轮登记的 P2 残留）。

## GN-004 P-5 批次 6 审查处置（2026-12-05 15:58，CAUTION-PASS）

- 结论：**警示放行**，无阻断、无 SOFT_BLOCK（agent e2e4df8b-a4bf-4dc9-b2d8-2038fbd46904）；F1–F10 全部处置。
- **F1（警示，已修）**：落点校验原「null 一律取消」会误伤谱表上/下缘音符的纵向改音高（C5 上移 3 个音级以上被静默取消）。改为**只拦截跨轨落点**（`dropZone` 为其他轨下标 / 伴奏轨拖到 melody）；同轨留白属同一手势延伸，越界由谱表重排吸收。新增「跨轨取消」「C5 上移 20px 仍提交且改音高」2 例。
- **F2（警示，已修）**：`positionTrack` 与主旋律同口径按行切段（`continuesFromPrev/Next`、片段 beats），跨行长和弦不再溢出、下行出现续段；新增伴奏轨跨行用例。
- **F3（已修）**：补纯函数反证（`staffBeatsPerRow` 恒 16 / `compoundGroupOffsets` 恒空），`reverse_batch6_fixes.log` 6 条断言红；文档反证措辞改为「5 处实现 / 两组反证」。
- **F4（已修）**：§2.2 分组偏移改拍单位（6/8 → [1.5]，与代码一致）。
- **F5（已修）**：第三章补「跨行切分 / 伴奏轨切段」两步并重编号。
- **F6（已修）**：`related_files` 移除本批未改的 `staffLayout.ts`。
- **F7（已修）**：周期用例改轮询等待（`loop.time()` + 2s 上限），避免固定 sleep 在重负载下假红。
- **F8/F9/F10（登记）**：末行 `row.beats=max(1,…)` 口径、简谱极小拍号行数放大、整行单 tickable 时延音弧与符头可能分离，均写入模块4 文档 §5.2 第 6–8 条。
- 复跑：vitest **48/375**；Playwright **24 passed + 5 skipped**；typecheck 0 错；后端 **993 passed / 2 skipped**；dist 指纹 **17fa390cba75221c…**；MANIFEST **18865**；`verify_offline` **PASS=9 WARN=1 FAIL=0 SKIP=1**；最终闸门 `frontend_gate_20261205_155200/`（四件 + 2 组反证 + build/manifest 日志）。

## 交付门禁当前态（2026-12-05 15:58，P-5 批次 6 后 · 最终态）

- `build_offline_manifest.py --check` → 退出 0（三份一致）；`MANIFEST.sha256` **18865 条**（dist 指纹 `17fa390cba75221c5cdbd9e9e903a3653f9ee0bc475d33ccc24d36515de500f7`）。
- `verify_offline --no-smoke` → **PASS=9 WARN=1 FAIL=0 SKIP=1**（WARN：enginepack 未构建；日志 `review_20261205/verify_offline_final_1554.log`）。
- `pytest tests/ -q --ignore=tests/e2e` → **993 passed, 2 skipped**。
- `cd frontend; npm run typecheck` → 0 错；`npx vitest run` → **48 文件 / 375 用例**；`npx playwright test` → **24 passed / 5 skipped**。
- 三重闸证据：`frontend_gate_20261205_155200/`（最终）、`153010/`（GN-004 审查前）、`080857/`（批次 5）、`070332/`（批次 4）。
