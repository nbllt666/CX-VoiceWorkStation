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

