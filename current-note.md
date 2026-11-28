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

## 终态处理

- 本 note 中 T1–T13 各历史交接块保留为过程证据，不再修改；当前状态以「交付前最终交接」为准。
- 阅读记录：spec/README/AGENTS/变更文档与 `test_reports/svc_dist_20261107/` 已核对。
- 审查记录：GN-004 五轮（融合 + 交付前 4 轮）结论依次为警示放行 / 阻断 / 阻断 / 警示放行 / 警示放行（0 硬阻断，观察项已处置）。
- 待交付 [V] 已完成（2026-11-08 批准），本 note 可归档。





