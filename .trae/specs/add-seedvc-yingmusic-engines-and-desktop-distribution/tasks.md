# Tasks — SVC 多引擎 + 音色库 + 离线引擎包 + 完整桌面/服务分发

> change-id: `add-seedvc-yingmusic-engines-and-desktop-distribution`
> 执行原则：分支级并发、失败仅回退该分支；闭合判据 = 产物存在 + 测试/命令 PASS + 证据落盘。
> 并发凭据：用户在前序 spec §2#9 明示解除并行上限；本 spec 默认最多 3 个并发分支。

## 0. 三段交接

### (1) 工程过程
- S0/S1 已闭合：7 条隔离方案（A–G）已产出（agent id 见 §3 台账），人类裁决 D1–D12 见 spec §2，融合定稿见 spec §9/§13。
- S2 已闭合：config 1.1.0→1.2.0、pyi 1.1.0、3 份新增 1.0.0 契约落地；既有 6 份冻结契约未改。
- S4 已闭合：T1→T2/T3/T4（P-A）→T5→T6（P-B）/T7/T8（P-C）→T9/T10（P-D）、T11（P-E）→T12→T13，均由 subagent 完成并按 `[P]` 组推进（agent id 见 §3）；9.2b blockmap 差分已于 2026-11-08 补实现。
- 修复轮次（GN-004 阻断后）：在线安装实装、桌面 E2E 补缺口与 `instance_id` 硬断言、YingMusic 固定输出目录收集、enginepack 签名 fail-closed、config 1.2.0 联动、草稿提交测试隔离、用最终代码重建 Windows/Linux 安装包、blockmap 块级差分。
- S5 已闭合：后端全量 pytest 通过（含本轮新增 YingMusic 固定输出目录用例）；契约 rubric、`verify_migration`、`verify_offline` 通过。
- S6 已闭合：交付 [V] 2026-11-08 批准（ASK-20261108-01）。

### (2) 交接状态
- Task 2–8、10–13：**已闭合**（2026-11-07；逐个闭合证据见 `.trae/documents/` 对应变更文档）。
- Task 1：**已闭合**（2026-11-07 交付 [V] 人类确认契约授权：config 1.2.0 / pyi 1.1.0 / 3 份新增 1.0.0）。
- Task 9：**已闭合**（9.2b blockmap 差分已补实现，48/48 断言 PASS；用户 2026-11-07 裁决已闭合）。
- GN-004 融合审查：**已闭合**（agent `6ea6fd33-5954-4df1-b90c-fde649ae5a65`，警示放行）。
- GN-004 交付前复审：**已闭合**（4 轮：阻断 → 阻断 → 警示放行 → 警示放行；最新 agent `e2af1b58-8b10-4df6-8cf6-0a6ffcfe4405`，0 硬阻断 / 0 SOFT_BLOCK）。
- 未实跑项：**已显式登记**（`.trae/documents/test_reports/svc_dist_20261107/summary.json` 的 `not_executed`，不记 PASS）。
- 契约授权（T1.3）：**已闭合**（交付 [V] 确认；请示记录见 current-note「请示闭环」）。
- 交付裁决：**已批准交付**（2026-11-08 交付 [V]，ASK-20261108-01；blockmap 已补实现）。

### (3) 最终结果
- 产出：`workstation/services/{svc,voice_refs}/`、`workstation/api/{svc,voice_refs,duet}.py`、`tools/{install_svc_engine,build_enginepack,verify_enginepack}.py` + `tools/svc_engines/`、`desktop/`、`deploy/`、`frontend/` 引擎/音色库页面、3 份新契约 + 2 份 MINOR 升级。
- 验证结论：后端 pytest 全绿（venv 3.13：747 passed / 2 skipped；系统 3.14：748 passed / 1 skipped，差异为环境条件跳过）；前端 vitest/E2E/Mock 回归通过；Docker 服务态、Windows Electron 实测、Linux AppImage/deb 打包静态校验、enginepack synthetic 离线链路、离线/迁移校验通过；真实引擎联网安装因网络失败已如实记录，未伪造 ready；blockmap 块级差分已补实现并从最终代码重建安装包。


## 1. 任务清单

- [x] Task 1: 引擎抽象、配置、契约与安装核心
  - [x] 1.1 新增 `workstation/services/svc/{__init__,base,registry,manifest,sovits}.py`：协议、DTO、错误码、`resolve_engine`、就绪缓存 60s；`sovits.py` 包装现有 inferer（行为/输出不变）
  - [x] 1.2 `config.default.json` 新增 `svc`/`voice_library`/`desktop`/`updater`/`enginepack` 段；`config.py` 增加对应 dataclass；`sovits_svc` 保留为兼容来源；新增 `CXO_VWS_SVC_DEFAULT_ENGINE`/`CXO_VWS_ENGINE_ROOT`/`CXO_VWS_DATA_ROOT`
  - [x] 1.3 [V] 契约升级（**主线程 GN-004 + AskUserQuestion**）：config → 1.1.0、pyi → 1.1.0；新增 `contracts/voice-ref.schema.json`、`contracts/svc-engine-manifest.schema.json`、`contracts/enginepack-lock.schema.json`（均 1.0.0）；既有 6 份冻结契约不改；同步 `tests/test_protocol_contract.py` 版本断言与 `tests/test_config_contract.py` 段清单（`_IMPLEMENTED_FUNCTIONS` 增项留到 T5）；按 s0601 记录影响面（执行中 config 因 `enginepack.require_signature` 追加升至 1.2.0）——**2026-11-07 交付 [V] 人类确认授权（请示 ASK-20261107-03）**
  - [x] 1.4 新增 `tools/install_svc_engine.py` 核心 + `tools/svc_engines/base.py` 插件钩子（clone/venv/weights/manifest/`--json-events`/`--dry-run`/`--offline` 接口）
  - [x] 1.5 `.gitignore`（R19）：`engines/seed-vc/`、`engines/yingmusic-svc/`、`engines/*/{checkpoints,.venv,engine.json}/`、`dist/enginepacks/`、`*.enginepack`；既有 `engines/demucs`、`engines/AudioSep` 不动
  - [x] 1.6 单测：注册表/未知引擎/异常映射/manifest 校验/就绪聚合（mock）
  - **闭合**：pytest 全绿；旧 SVC 无回归；schema 校验通过；`git status` 无引擎产物。

- [x] Task 2: Seed-VC 适配器与安装插件（[P-A]，依赖 T1）
  - [x] 2.1 `svc/seedvc.py`：参数映射（source/target/output/diffusion-steps/f0-condition/semi-tone-shift/checkpoint/fp16）、音色卡/参考音频校验、超时与错误映射
  - [x] 2.2 `tools/svc_engines/seedvc.py`：固定 commit、独立 venv、依赖、权重下载/校验、写 `engine.json`
  - [x] 2.3 单测：命令构建、缺权重未就绪、`--dry-run` 计划、幂等
  - **闭合**：单测通过；无网络可读失败；`git status` 无 `engines/seed-vc/`。

- [x] Task 3: YingMusic-SVC 适配器与安装插件（[P-A]，依赖 T1）
  - [x] 3.1 `svc/yingmusic.py`：manifest `entry`/`args_template` 渲染、`--help` 预检 60s 缓存、音色卡/transpose 透传
  - [x] 3.2 `tools/svc_engines/yingmusic.py`：repo/权重/venv/manifest（含权重清单与 SHA256）
  - [x] 3.3 单测：模板渲染、缺占位符未就绪、预检超时、参数透传
  - **闭合**：单测通过；`reasons` 可读；`git status` 无 `engines/yingmusic-svc/`。

- [x] Task 4: 音色库后端（[P-A]，依赖 T1）
  - [x] 4.1 `services/voice_refs/{store,analyze,quality,recommend,abtest}.py`：CRUD、归一化（16-bit mono 44.1k，8–60s）、音域画像（复用 `vocal_analysis`）、质量分、推荐、A/B
  - [x] 4.2 `api/voice_refs.py`：`GET|POST /api/voice-refs`、`GET|DELETE /{id}`、`POST /{id}/ab`、`GET /{id}/export`（`.cxvoice` 单卡 zip）、`POST /api/voice-refs/import`（`.cxvoice` 单卡 / `.cxvoicelib` 多卡 zip：`cards/<vr_id>/{meta,ref,preview}`）；`realpath` 白名单（含符号链接用例）
  - [x] 4.3 单测：建卡/分析误差（正弦波音高）/质量分/越界 400/A-B 仅两就绪引擎/导出导入往返
  - **闭合**：API 与存储测试全绿；列表摘要 10ms 级（fixture 100 卡）。

- [x] Task 5: API、流水线、工具面接入（依赖 T1–T4）
  - [x] 5.1 `api/svc.py`：`GET /engines`、`GET /engines/{id}/models`、`POST /infer`、`GET /diagnostics`；`main.py` 挂载 `/api/svc`
  - [x] 5.2 `api/sovits_svc.py` 改为经注册表，保留旧路径与响应形状
  - [x] 5.3 `song_pipeline`/`duet_pipeline` 接受 `svc_engine`/`voice_ref_id`/`reference_audio_path`；合唱额外接受 `voice_ref_id_a`/`voice_ref_id_b` 与 `reference_audio_path_a`/`reference_audio_path_b`（缺省回退单值，旧 `model_a`/`model_b` 不变）；任务 params 与步骤记录引擎
  - [x] 5.4 `tool_registry` 的 `svc` 增 `list_engines`，`infer` 透传；`list_svc_engines`/`svc_infer` 薄委托实现；`_IMPLEMENTED_FUNCTIONS` 增两项；工具总数 18
  - [x] 5.5 测试：三端点、旧接口兼容、503/400/502/504、流水线透传、工具面同构
  - **闭合**：全部测试全绿；签名匹配通过。

- [x] Task 6: 前端引擎选择、音色库与模型页（[P-B]，依赖 T5）
  - [x] 6.1 `api/svc.ts`/`api/voiceRefs.ts`/`types.ts` 扩展
  - [x] 6.2 翻唱/合成/合唱：引擎选择器、就绪徽标、未就绪禁用 + 安装命令、音色卡选择器（或临时上传）
  - [x] 6.3 新增「音色库」Tab：列表/标签/试听/质量分/音域画像/A-B/导入导出
  - [x] 6.4 模型页：按引擎分区 + 诊断信息
  - [x] 6.5 vitest + Playwright E2E + `VITE_MOCK=1` 回归（s0402 三重闸门）
  - **闭合**：typecheck 0 错、vitest/build/E2E/Mock 全绿，证据落盘。

- [x] Task 7: 服务态分发（[P-C]，依赖 T5）
  - [x] 7.1 `Dockerfile` 更新（挂载 `/app/engines`、`/app/data`、引擎缺失说明）；`deploy/compose.yml`
  - [x] 7.2 `deploy/systemd/cx-voiceworkstation.service`；`deploy/windows/install-service.ps1`（NSSM 优先 + 手动指引）
  - [x] 7.3 Docker 实测：构建/运行、`/health`、`/ui/`、`/mcp`、`/api/svc/engines`、音色库 API；证据落盘
  - **闭合**：Docker 实测 PASS；systemd/服务脚本静态校验通过。

- [x] Task 8: Windows 桌面壳（[P-C]，依赖 T5）
  - [x] 8.1 `desktop/`：单实例、托盘、开机自启、端口 8200–8210 自愈 + `/health` 实例标记、解释器链（resources → .venv → vendor → 系统 3.13）、spawn/退避重启/熔断、日志轮转 + 查看器 + 诊断导出、Job Object + taskkill
  - [x] 8.2 首启向导（独立页）：环境体检、选引擎、镜像/设备、流式安装（`--json-events`）、可取消/续传
  - [x] 8.3 Playwright-Electron 实测：窗口、`/health`、关窗入托盘、杀后端重启、端口占用自愈、退出无残留
  - **闭合**：实测证据齐备；失败路径显示可读诊断。

- [x] Task 9: Windows 打包与更新（[P-D]，依赖 T8）
  - [x] 9.1 electron-builder：NSIS（单用户免管理员）+ portable zip；内嵌裁剪运行时 + 离线 wheels；图标/版本信息
  - [x] 9.2 更新器：stable/beta、清单 Ed25519 + SHA256、升级前备份/失败回滚、config 迁移
  - [x] 9.2b blockmap 差分：**已实现**（`lib/blockmap.js` + `applyDelta` + `scripts/make-blockmap-diff.js`；48/48 断言 PASS；用户 2026-11-07 裁决「要求补实现」已闭合）
  - [x] 9.3 卸载：默认保留数据，可勾选清理引擎/音色（默认保留已实测；`--clean-data` 未实跑）
  - [x] 9.4 更新与卸载必须脚本化实测（本地静态更新源 + 实际安装/升级/回滚/卸载），不接受仅“可复现脚本”自述；证据落盘
  - **闭合**：安装包与 portable 产物存在；整包与 blockmap 差分更新、回滚、卸载实测证据齐备。

- [x] Task 10: Linux 桌面打包（[P-D]，依赖 T8）
  - [x] 10.1 AppImage + deb，`.desktop` 与图标；解释器链含 `python3`（3.13 校验）
  - [x] 10.2 打包环境：WSL 安装 Node 24 或容器化 electron-builder；不得以 `--dir` 替代产物
  - [x] 10.3 静态校验：`--appimage-extract`、`dpkg -c`、`desktop-file-validate`、`ldd`
  - [x] 10.4 证据标注「GUI 未实跑（无 DISPLAY）」
  - **闭合**：产物存在 + 静态校验 PASS + 未实跑声明落盘。

- [x] Task 11: enginepack 离线包（[P-E]，依赖 T1–T3）
  - [x] 11.1 `tools/build_enginepack.py`：固定 commit/revision → wheelhouse + 权重 → `.enginepack` + `INDEX.json` + `MANIFEST.sha256` + minisign 签名 + `engine.lock.json`
  - [x] 11.2 `tools/verify_enginepack.py`：验签 → 包哈希 → 解包逐文件比对 lock
  - [x] 11.3 `install_svc_engine --offline --pack`：验签/哈希 → 建 venv → `pip install --no-index` → 写 manifest
  - [x] 11.4 分层 T0–T3 与文件级差分包（应用后哈希=目标整包）
  - [x] 11.5 测试：篡改必 FAIL、断网安装、幂等、差分校验
  - **闭合**：离线安装实测 `ready=true`（synthetic 链路）；篡改用例 FAIL；证据落盘 `.trae/documents/20261107_模块5_离线引擎包.md`。真实权重/签名未实测（本机无物料/minisign）。

- [x] Task 12: 全量回归与证据（依赖 T1–T11）
  - [x] 12.1 后端 pytest 全量、契约 rubric、`verify_migration`
  - [x] 12.2 前端 tsc/vitest/build + E2E + Mock 回归
  - [x] 12.3 Docker 服务态复跑；Windows 桌面 Electron 复跑；enginepack 断网安装复跑
  - [x] 12.4 `verify_offline.py` 增 enginepack 段（已交付硬校验/未交付 WARN）
  - [x] 12.5 证据落盘 `.trae/documents/test_reports/svc_dist_<date>/summary.json`
  - **闭合**：全部 PASS；未实跑项显式标注；无伪 PASS。

- [x] Task 13: 文档与 AGENTS（依赖 T12）
  - [x] 13.1 README：三引擎对比与安装、音色库、enginepack 分层与生成、三种分发、更新/卸载、GPU/CPU 预期、故障排查、许可归属
  - [x] 13.2 AGENTS：`desktop/` 边界、引擎 manifest 契约、Electron 覆盖范围、enginepack 不入 git
  - [x] 13.3 离线口径与安全边界（无鉴权、默认回环、更新验签）
  - **闭合**：文档评审通过；口径与代码一致。

## 2. 依赖关系

```text
T1 ──┬──> T2 (P-A)
     ├──> T3 (P-A)
     └──> T4 (P-A)

T1–T4 ──> T5 ──┬──> T6 (P-B)
                ├──> T7 (P-C)
                └──> T8 (P-C) ──┬──> T9 (P-D)
                                 └──> T10 (P-D)

T1–T3 ──> T11 (P-E)

T5–T11 ──> T12 ──> T13
```

- T2/T3/T4 可并行（各自独立文件）；T7/T8 可并行；T9/T10 可并行；T11 与 T5–T10 可并行。
- T1 失败阻断全部；契约 1.3 未获授权时 T1 不得勾选。

## 3. 执行台账

| 阶段标签 | [P]组 | subagent_type | 预期产物 | actual agent id | 第二落点 | 失败回退点 | 状态 |
|---------|------|--------------|---------|-----------------|---------|-----------|------|
| S1-A 保守 | P1 | parallel-sub-agent | 方案 A | a3ce58a9-0467-4b5d-8812-cbe4950be116 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 | 已完成 |
| S1-B 平衡 | P1 | parallel-sub-agent | 方案 B | 48181585-ed0c-461c-bf33-cd83af67d46d | 同上 | S0 | 已完成 |
| S1-C 引擎深集成 | P2 | parallel-sub-agent | 方案 C | 9c9987d7-306c-4855-ac4f-eb278d36ef66 | 同上 | S0 | 已完成 |
| S1-D 分发体验 | P2 | parallel-sub-agent | 方案 D | e4bcc090-bdf7-4018-af3a-c91b4bf9450c | 同上 | S0 | 已完成 |
| S1-E 插件化 | P2 | parallel-sub-agent | 方案 E | 901ab9ba-e2c4-4d1c-9ed8-c3f8baf2e571 | 同上 | S0 | 已完成 |
| S1-F 音色库 | P3 | parallel-sub-agent | 方案 F | 9eb4604b-a7c2-4ddc-806f-2ed51d055316 | 同上 | S0 | 已完成 |
| S1-G 离线包 | P3 | parallel-sub-agent | 方案 G | d7144892-7aa4-438e-8f6f-a695a595467f | 同上 | S0 | 已完成 |
| T1 引擎抽象 | — | parallel-sub-agent | svc 包 + config + 契约 + 安装核心 | 7e70854f-778c-45b9-8547-e0f61205c3ff | `.trae/documents/<date>_模块2_SVC引擎抽象.md` | 执行时实测基线 | 已完成 |
| T2 Seed-VC | P-A | parallel-sub-agent | 适配器 + 安装插件 | 55058f69-504b-4ad1-8fe5-4b1c74567ade | `.trae/documents/<date>_模块2_SeedVC.md` | T1 | 已完成 |
| T3 YingMusic | P-A | parallel-sub-agent | 适配器 + 安装插件 | 3fc23374-346a-4028-a4bf-5f30f13e4259 | `.trae/documents/<date>_模块2_YingMusic.md` | T1 | 已完成 |
| T4 音色库后端 | P-A | parallel-sub-agent | store/analyze/quality + API | 3805a343-180f-4a61-91ee-cfbe68df48b5 | `.trae/documents/<date>_模块3_音色库后端.md` | T1 | 已完成 |
| T5 接入 | — | parallel-sub-agent | API/pipeline/tool | 99d84e84-8662-4eeb-936b-9e03b367ac4c | `.trae/documents/<date>_模块2_SVC接入.md` | T1–T4 | 已完成 |
| T6 前端 | P-B | parallel-sub-agent | 选择器/音色库/模型页 | f7b9692d-8adc-42ac-8940-30eac64f04b9 | `.trae/documents/<date>_模块3_SVC前端.md` | T5 | 已完成 |
| T7 服务态 | P-C | parallel-sub-agent | Docker/compose/systemd/服务脚本 | 4afceba6-9149-4dea-9e20-7004a3bb2888 | `.trae/documents/<date>_模块5_服务态分发.md` | T5 | 已完成 |
| T8 Windows 桌面 | P-C | parallel-sub-agent | Electron 壳（托盘/自启/重启/日志/向导） | 5f1e40cb-3352-4bde-9134-4a79d05e8124 | `.trae/documents/<date>_模块5_Windows桌面.md` | T5 | 已完成 |
| T9 Windows 打包 | P-D | parallel-sub-agent | NSIS/portable + 更新器 + 卸载 | 8bd43cd9-9824-4693-bcc9-a548b70b19bf | `.trae/documents/<date>_模块5_Windows打包.md` | T8 | 已完成 |
| T10 Linux 桌面 | P-D | parallel-sub-agent | AppImage/deb + 静态校验 | b75cf6ff-bb1e-4341-86cd-9beec48eb48b | `.trae/documents/<date>_模块5_Linux桌面.md` | T8 | 已完成 |
| T11 enginepack | P-E | parallel-sub-agent | build/verify/offline + 差分 | b2d38a2f-dec7-455c-a34b-47ce47872444 | `.trae/documents/<date>_模块5_离线引擎包.md` | T1–T3 | 已完成 |
| T12 回归 | — | parallel-sub-agent | 全量证据 | feabb8db-5f56-437e-a6e5-16bef2626e48 | `.trae/documents/test_reports/svc_dist_<date>/summary.json` | T5–T11 | 已完成 |
| T13 文档 | — | parallel-sub-agent | README/AGENTS/离线口径 | a508bb21-3489-451c-88dd-dd12b5248115 | `.trae/documents/<date>_模块5_文档.md` | T12 | 已完成 |
| GN-004 融合审查 | — | GN-004 | 融合审查结论 | 6ea6fd33-5954-4df1-b90c-fde649ae5a65 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` + `current-note.md` | S1 | 已完成（警示放行） |
| GN-004 交付前（首轮） | — | GN-004 | 交付审查结论 | 6e85996b-32eb-44ed-b90d-229705610aba | `.trae/documents/test_reports/svc_dist_<date>/summary.json` + `current-note.md` | T13 | 已完成（阻断：B1 + S1–S4） |
| GN-004 交付前（复审 1） | — | GN-004 | 复审结论 | 43288a31-18d4-4603-aa35-40fa8afef31c | `gn004_delivery_review_1.md` | T13 | 已完成（阻断：B2 交付包陈旧、B3 1.3 假闭合、SB-B 草稿测试污染；previous_id=6e85996b-32eb-44ed-b90d-229705610aba，retry_count=1） |
| GN-004 交付前（复审 2） | — | GN-004 | 复审结论 | 52bcf2be-bd26-4567-b321-32893034cd2d | `gn004_delivery_review_3.md` | T13 | 已完成（警示放行；SOFT_BLOCK 阶段级状态已修；previous_id=43288a31-18d4-4603-aa35-40fa8afef31c，retry_count=2） |
| GN-004 交付前（复审 3） | — | GN-004 | 复审结论 | e2af1b58-8b10-4df6-8cf6-0a6ffcfe4405 | `gn004_delivery_review_4.md` | T13 | 已完成（警示放行；0 硬阻断 / 0 SOFT_BLOCK；观察项 O1–O8 已处置；previous_id=52bcf2be-bd26-4567-b321-32893034cd2d，retry_count=3） |

## 4. 边界与约束

- 引擎/权重/venv/engine.json/enginepack 不入 git；既有已入仓的 `engines/demucs`、`engines/AudioSep` 不动。
- 既有 6 份冻结契约不得修改；契约升级需 [V] 授权，只增不改。
- `frontend/` 不引 Electron API；`desktop/` 不写业务逻辑。
- 引擎输入/模型/音色路径必须白名单 + `realpath` 校验。
- 默认引擎保持 `sovits_svc`；旧 REST/流水线/工具调用零改动。
- 不走常驻 sidecar、不做完整插件 SDK、不做账号鉴权、不做 macOS。
- 修复/优化先写 `.trae/documents/` 文档，再改代码。

