# AGENTS.md — CX-O VoiceWorkStation 模块级规则（作曲界面五线谱重构 S4 生效）

> 🚨 【最高优先级规则】本文件为本服务开发的强制约束，优先级高于所有临时提问、上下文对话、自定义需求，所有输出必须 100% 符合本文件要求，违反规则的内容必须自动修正后再输出。

> 📌 【上下文保留规则】本文件为核心规则文件，任何上下文压缩、裁剪、溢出场景下必须完整保留本文件的全部内容，不得删减、忽略本文件的任何规则；所有自动压缩、批量处理行动前必须先读取本文件的完整内容。

## 一、规则定位

本文件为**模块级 AGENTS.md**（rules-4 §三），绑定 spec `redesign-composition-staff-editor` 后端模块 0–5 的开发边界，与全局 `c:\CX-O\AGENTS.md` 及 `.trae/rules/rules-0~7.md` 共同生效；冲突时以全局与 rules 为更细粒度约束。

> 变更注记（2026-09-05，spec `split-audio-workstation-cxfc-modelstation`）：训练相关模块已迁出至 `CXO-ModelStation/`，本服务聚焦作曲/翻唱CXFC，详见文末「五、变更注记」。

## 二、AC 范式通用约束（rules-4 §4.3）

```yaml
prohibitions:
  - 禁止删除、修改、覆盖、移动 CX-O 根 public/ 目录下的任何内容（本 spec 人类裁决：契约不落位 public/，public/ 保持零触碰）
  - 禁止在模块间直接导入其他模块的内部实现代码
  - 禁止写入不符合数据契约的数据（歌谱一律经 validate_score 校验）
  - 禁止创建不符合命名规范的模块目录

binding_rules:
  - 契约唯一真相源 = .trae/specs/redesign-composition-staff-editor/contracts/（已冻结，变更走 s0601）
  - 模块3 draft_registry → 模块1 arranger 仅经 voicews_music.pyi 声明签名调用（arrange_track）
  - 模块4/5（api 层）→ 模块3 仅经 draft_registry 公开函数；不得绕过 execute_command 直接改草稿
  - 所有对外接口必须严格匹配 voicews_music.pyi 存根签名（含异常约定）
```

## 三、本 spec 开发边界

### 3.1 可修改范围（模块 ↔ 路径映射，tasks.md §1）

| 模块 | 路径 | 性质 |
|------|------|------|
| 模块0_歌谱契约核心 | `workstation/music/score.py`（演进 v1→v2）+ `workstation/music/inventory.py`（新增） | 契约实现 |
| 模块1_自动编排器 | `workstation/music/arranger.py`（新增，纯函数） | 新模块 |
| 模块2_多轨渲染管线 | `workstation/music/accompaniment.py`（改造）+ `workstation/services/song_pipeline.py`（接入） | 改造 |
| 模块3_草稿命令总线 | `workstation/music/draft_registry.py`（新增） | 新模块 |
| 模块4_REST端点 | `workstation/api/music.py`（扩展 /drafts） | 扩展 |
| 模块5_CXFC工具面 | `workstation/api/cxfc_plugin.py`（演进） | 演进 |
| 测试 | `tests/`（pytest） | 随模块产出 |

范围外文件改动必须先写 `.trae/documents/` 变更文档（rules-6 §三：修复前必写）。

### 3.2 契约要点速查（冻结文本为准）

- 歌谱 v2：`accompaniment_tracks[]`（id/name/program/mode/style/volume/pan/events），打击乐轨 `program=-1`（鼓键名枚举见 music-inventory），v1 输入经 migrate_v1_to_v2 幂等迁移
- 命令协议：21 命令经 execute_command 单一入口（1.1.0 新增 `rename_track`，伴奏轨重命名、同名空操作）；原子性（校验→应用→整谱校验→undo 入栈→version+1→原子落盘）；10 错误码；note_id=轨内事件序号
- 配置：MusicConfig 12 字段 auto_fill；**OBS-4 注记——diffsinger_python 等路径现状有效值必须经配置文件继承，不得因契约默认值（空串）退化**
- **OBS-3 注记——v1 裸 dict 缺 accompaniment_style 不触发迁移，模块0 测试必须显式覆盖此边界**

### 3.3 渲染管线要点

- SMF format 1：轨 0 元轨；每乐器轨独立 MTrk，通道按轨序映射（跳过 9）；轨首 program change + CC7(volume) + CC10(pan) 直写；打击乐轨全部事件通道 9、不写 program change
- fluidsynth CLI：选项（-F/-r）在位置参数之前；单次渲染出单条伴奏 WAV，mixer 接口零改动

### 3.4 测试与合规

- 每模块配套 pytest 单测（模块0：schema v2 正反例+迁移幂等+OBS-3 边界；模块1：各节奏型 events 断言；模块2：SMF 字节级断言；模块3：逐命令+undo/redo+原子性；模块4/5：API/CXFC 测试）
- 前端相关变更走 s0402 三重闸门（单测→E2E→Mock 回归，不跳关）
- 终端输出格式 `[timestamp] [INFO/ERROR] [elapsed]`；API Key 禁止入日志

### 3.5 失败回退

按 tasks.md §3 批次回退锚点执行：批次B失败→模块0完成点；批次C失败→批次B完成点；批次D失败→模块3完成点。禁止跨锚点带病推进。

## 四、参考锚点

- 需求/裁决：`c:\CX-O\.trae\specs\redesign-composition-staff-editor\spec.md`
- 编排/台账：`c:\CX-O\.trae\specs\redesign-composition-staff-editor\tasks.md`
- 冻结契约：`c:\CX-O\.trae\specs\redesign-composition-staff-editor\contracts\`
- 融合设计：`c:\CX-O\.trae\specs\redesign-composition-staff-editor\schemes\merged.md`

## 五、变更注记（2026-09-05，spec `split-audio-workstation-cxfc-modelstation`）

> 本段为事实性边界更新，不改动上文各段既有规则；上文与本文冲突处，以本段反映的当前服务边界为准。

### 5.1 模块边界变更

- **训练相关模块已迁出**：`sovits_svc_trainer`、`dataset_builder`、`voxcpm_client`、`api/datasets.py`、`api/workflow.py` 已于 2026-09-05 迁出至 `c:\CX-O\CXO-ModelStation\`（后端包 `modelstation/`，端口 8300）。本服务不再提供训练/数据集/批量语料/workflow API，聚焦**作曲/翻唱CXFC**（作曲/歌曲合成/SVC 翻唱推理/CXFC 插件）。

### 5.2 变更注记（2026-09-06，spec `enhance-cover-pitch-analysis-duet`）

- **翻唱能力扩展**：新增音域分析自动升降 key（`services/vocal_analysis.py` + `voice_profile_store.py` + `api/cover.py` 的 /analyze、/model-profiles；目标画像跨服务只读 `CXO-ModelStation/data/training/sovits_svc`，MD5 缓存于 data/voice_profiles）与双人合唱分离流水线（`services/vocal_separator.py` + `duet_pipeline.py` + `api/duet.py`，六阶段 separate→split→analyze→svc_a/svc_b→mix；模型可空=保留原声；mixer 新增 mix_tracks 多轨向后兼容）。
- **分离引擎**：`engines/{demucs,AudioSep}/`（第三方，Audio-AGI/AudioSep + facebookresearch/demucs，2026-09-06 克隆就位），子进程环境隔离（config `separation` 段分设 python_path）；权重未就位时相关端点 503 含 `tools/setup_separation.py` 指引；权重下载见 `DEPLOY-SEPARATION.md`。
- **audio-files category 新增** `duet` → data/duet。
- **本服务保留 API**：`/api/music/*` 全量、`/api/sovits-svc/infer`、`/api/sovits-svc/models`（只读）、`/api/audio-files/*`（songs / svc-results）、CXFC `/tools` `/skills` `/call`、`/health`。
- **新增受控上传端点**：`POST /api/audio-uploads`（multipart 字段 `file`），落盘 `data/input/`（即 infer 白名单根），作为主前端翻唱面板的音频入口；不暴露于 audio-files category。
- **`models_dir` 指向 ModelStation 只读**：`SoVitSSVCConfig` 已移除 `output_dir`/`training_data_dir`，新增 `models_dir`（默认解析至 `CXO-ModelStation/data/models/sovits_svc`，仅列表+推理输入，禁止写入）与 `infer_output_dir`（默认本服务 `data/svc-results/`）。
- **`sovits_svc_infer.py` 双副本声明**：本服务（翻唱）与 ModelStation（试听）各持一份独立副本，自此独立演化、互不同步、不设同步义务（spec 冻结条款，GN-004 不将两侧差异视为漂移）。
- 消费方影响：训练类调用方必须改连 `http://127.0.0.1:8300`（端点路径与原 8200 同形）。

## 六、变更注记（2026-11-01，spec `port-vws-with-daw-frontend-and-mcp`）

> 本节为独立迁移后的当前边界；与上文冲突处，以本节为准。

- **项目根**：`c:\CX-VoiceWorkStation`；契约唯一真相源：`contracts/`（既有 6 文件冻结，新增 `voicews_protocols.pyi` 1.0.0、`audio-project.schema.json` 1.0.0、`workstation-config.schema.json` 1.0.0）。既有契约不得修改，变更走 s0601；新增文件经人类授权。
- **目录豁免**：沿用 `workstation/`、`tests/`、`data/`、`engines/`、`tools/`、`contracts/` 物理布局，不新建 rules-2 的 `modules/模块N_*` 与 `public/`；原因：源 spec `redesign-composition-staff-editor` 冻结布局，迁移保持兼容。
- **契约解析**：唯一入口 `workstation/contracts.py`；禁止各模块自行推导外部仓根或相对 `..` 拼接。
- **配置**：`config.default.json`（默认值，含外部资源路径）+ `config.json`（可选用户覆盖）+ 环境变量三层合并；`config.py` 不含外部仓路径字面量。外部资源（ModelStation/DiffSinger）只读，缺失可读降级。
- **协议**：CXFC `/tools` `/skills` `/call` 由 `workstation/protocols/tool_registry.py` 驱动，`tool_scope` 只影响发现面，`/call` 始终全量 18 工具；MCP 提供 stdio（`workstation.mcp.stdio_server`，SDK 主/手写兜底，桥接 `/call`）与 Streamable HTTP `/mcp`。
- **前端**：全新自研 `frontend/`（React18+Vite+VexFlow+Tone+WaveSurfer+dockview），生产由 FastAPI 托管 `/ui`；不复制 APP-Frontend，不引入 Electron。
- **运行**：单 worker `--workers 1`；重任务走 `workstation/jobs` 有界队列 + ProcessPool；草稿启动水合与 TTL 清扫。
- **测试/闸门**：后端 pytest；前端 tsc/vitest/Playwright/axe；离线 `tools/verify_offline.py`；前端变更走 s0402 三重闸门。
- **安全**：不做鉴权/账号；默认绑定 127.0.0.1；README 已标注不可暴露到不可信网络。
- **文档锚点**：README（用户向）、本 AGENTS.md（代理向）、`.trae/documents/` 变更记录、`.trae/specs/port-vws-with-daw-frontend-and-mcp/` 三件套。

## 七、变更注记（2026-11-07，spec `add-seedvc-yingmusic-engines-and-desktop-distribution`）

> 本节为 SVC 多引擎 / 音色库 / 离线引擎包 / 三种分发落地后的边界；与上文冲突处，以本节为准。

### 7.1 `desktop/` 与 `frontend/` 边界

- `desktop/` 是 Electron 壳：只做进程管理（spawn uvicorn、端口自愈、崩溃重启/熔断、退出清理）、窗口/托盘/自启/日志/诊断/首启向导/更新器。**不得写业务逻辑，不得 `import workstation`**，也不得复制后端实现。
- `frontend/` **不得依赖 Electron API**（不得 `require('electron')`、不得读 `window.bootstrap`）。唯一例外是 `desktop/renderer/` 自己的页面（状态页/向导/日志页），它不属于 `frontend/`。
- `desktop/` 通过环境变量 `CXO_VWS_DATA_ROOT` / `CXO_VWS_ENGINE_ROOT` 与 `--json-events` 的安装器 CLI 与后端协作，不引入新的进程内契约。

### 7.2 引擎 manifest 契约

- `engines/<id>/engine.json` 是引擎就绪状态的**唯一真相源**；`workstation/services/svc/manifest.py` 是唯一读写/校验入口，其他模块不得自行推断就绪。
- manifest 受 `contracts/svc-engine-manifest.schema.json`（1.0.0）约束：`schema_version`、`sdk_version`、`engine_id`、`kind`、`repo{url,commit}`、`runtime{venv,entry}`、`weights[]`、`cli.args_template`、`health{probe,timeout_s}`、`installed_at`。
- `sdk_version` 与后端支持版本不兼容时，必须返回 `ready=false` + 可读 `reasons[]`，**不得抛异常/崩溃/500**；缺失字段、venv 不可执行、入口/权重文件缺失同理。
- 引擎 id 冻结为 `sovits_svc` / `seedvc` / `yingmusic`，默认引擎 `sovits_svc`；零样本引擎的参数以 manifest 的 `entry` / `args_template` 为准，禁止硬编码未经 `--help` 预检的 CLI。

### 7.3 enginepack 与离线介质

- 介质不入 git：`dist/enginepacks/`、`*.enginepack`、`engines/seed-vc/`、`engines/yingmusic-svc/`、`engines/*/{checkpoints,.venv,engine.json}` 均在 `.gitignore`；`engines/demucs`、`engines/AudioSep` 保持原状。
- 包内 `engine.lock.json` 受 `contracts/enginepack-lock.schema.json`（1.0.0）约束；`pack.meta.json` 承载 synthetic/tier/compression 等非契约字段（lock 为 `additionalProperties=false`，不得扩字段）。
- 验签/哈希失败必须**拒绝安装或更新**并返回非 0 退出码，且不得写 `engine.json`（不允许假 ready）；安装/差分应用必须走 staging + 原子 rename，失败清理 staging 并回滚。
- 分层 T0–T3 与文件级差分包语义冻结：差分包应用后必须校验「逐文件哈希 = 目标整包」。

### 7.4 契约现状

- `contracts/` 目录现有 **11 份契约文件 + `README.md`**：6 份既有冻结（`score-v2` / `command-protocol` / `music-inventory` / `music-config` / `voicews_music.pyi` + 冻结说明 `README.md`）、既有 3 份（`voicews_protocols.pyi` / `audio-project.schema.json` / `workstation-config.schema.json`）、本次新增 3 份（`voice-ref.schema.json` / `svc-engine-manifest.schema.json` / `enginepack-lock.schema.json`，均 1.0.0）。
- 本次将 `workstation-config.schema.json` 与 `voicews_protocols.pyi` 升至 **1.1.0（MINOR，只增不改）**；新增 `svc` / `voice_library` / `desktop` / `updater` / `enginepack` 段与 4 个新签名，旧字段与旧签名保留。后续因 `enginepack.require_signature`（默认 true）将 config 追加升至 **1.2.0**。
- `contracts/README.md` 为 2026-07-24 原始 5 契约的**冻结说明（历史）**，不是最新清单；当前 11 契约 + README 的权威清单以本节为准。
- **既有 6 份冻结契约不得修改**；任何契约变更走 s0601，并同步下游 Mock、前端类型与测试。
- **2026-11-29 版本更新（本节权威，冲突以上述末条为准）**：`command-protocol.schema.json` **1.4.1**（PATCH：补登 arrange_track 的 `CHORD_UNSUPPORTED` 与 `arrange_*_limit` 载荷）；`enginepack-lock.schema.json` **1.1.0**（MINOR：`files[].path` 收紧为 `payload/*` 或 `pack.meta.json`，禁止 `..`）；`audio-project.schema.json` **1.1.0**（MINOR：新增可选 `revision` 作为乐观并发令牌，PUT 支持 `If-Match` → 412）。三份均走 s0601，四字段注记见 `contracts/README.md`。

### 7.5 工具面

- 工具总数仍为 **18**，工具名不变；`svc` action 由 2 个扩为 **3 个**（`list_models` / `list_engines` / `infer`），`infer` 新增 `engine` / `voice_ref_id` / `reference_audio_path` / `engine_params` 透传，旧参数保持兼容。
- MCP 与 CXFC `/call` 结果同构（共用 `tool_registry`）；`/tools` 的 `tool_scope` 只影响发现面，不改变 `/call` 的全量分发。
- 旧 REST `/api/sovits-svc/infer`、`/api/sovits-svc/models` 保留为 `engine=sovits_svc` 兼容别名，响应形状不变。

### 7.6 未实跑项口径（强制）

- 以下项目在证据中**必须显式标注「未实跑」及原因，不得记为 PASS**：Linux 桌面 GUI（无 DISPLAY，仅打包 + 静态校验）、真实 SVC 引擎联网安装与推理（未下载权重、`engines/` 未安装）、Windows Authenticode 代码签名（无证书）、systemd 真实加载与 NSSM 真实安装（本机无 systemd/NSSM）、卸载 `--clean-data` 分支（会删除真实用户数据，未授权）、真实（非 synthetic）enginepack 构建（无真实 wheelhouse/权重/minisign）。
- 未实跑项统一登记在 `.trae/documents/test_reports/svc_dist_20261107/summary.json` 的 `not_executed`；静态校验、`--dry-run`、synthetic 链路只能证明链路形状，不得替代运行时证据。

## 八、变更注记（2026-11-08，spec `fix-engine-install-library-conflict-compose-ui`）

> 本节记录引擎在线安装、曲库 stale 任务收敛、作曲工作区重做与桌面秒开后的边界；不改动上文既有规则，与上文冲突处以本节为准。

- **安装 API**：`POST|GET /api/svc/engines/{id}/install` 由 `workstation/services/svc/install_manager.py` 单例任务表承接，按 engine 去重；`running` 复用同一 `task_id`，结束后再次 POST 视为重新安装。子进程统一走 `tools/install_svc_engine.py --json-events`，事件上限 200、日志尾部 100；成功调用 `registry.invalidate_readiness()`，失败不写 `engine.json`；`sovits_svc` 与未知引擎 400。不得绕过该管理器直接 spawn 安装进程。
- **曲库读时归一**：`SongPipelineService.get_task` / `list_songs` 在读取时把「磁盘 `pending/running` 且进程内任务表无该 id」映射为 `failed`（error「服务重启，任务已中断」），**不重写 metadata**；`workers>1`（`--workers` / `WEB_CONCURRENCY`）时跳过归一并告警；仅进程内真实运行任务返回 409。单 worker 约束不变。
- **作曲单一 transport**：`frontend/src/features/compose/music/TransportProvider.tsx` 为全站唯一 transport 实例，`ComposeToolbar` / `ScorePanel` / `StaffScore` / 时间线共用；`TopBar` 仅保留品牌/健康/主题/语言/命令；编辑命令统一经 `useComposerCommands`，成功以服务端快照/version 为准。冻结的 20 命令协议与歌谱契约未改。
- **桌面提前导航与启动优化**：`desktop/lib/backend.js` 在端口可导航（TCP connect + `GET /ui/` 200）时发出事件，`main.js` 立即 `loadURL(/ui/)`，不等完整 READY，后端 >3s 才显示状态页；CXFC 注册/心跳改为后台任务，CXFC 的 `httpx.AsyncClient` 构造改 `asyncio.to_thread`，`music21` 改为惰性导入。桌面壳仍不得写业务逻辑。
- **证据口径**：T6 回归证据在 `.trae/documents/test_reports/ui_fix_20261108/summary.json`；打包态冷启动、真实联网引擎安装、Linux GUI 等未实跑项必须继续显式标注，不记 PASS。

## 九、变更注记（2026-11-28，spec `fix-engine-install-library-conflict-compose-ui` 收尾）

> 本节记录命令协议 1.1.0 的 MINOR 变更与轨道重命名落地；与上文冲突处以本节为准（§八「冻结的 20 命令协议未改」保留为 2026-11-08 当时事实）。

- **契约**：`contracts/command-protocol.schema.json` 升至 **1.1.0（MINOR，只增不改）**，新增第 21 命令 `rename_track`（args `{draft_id, track_id, name}`，`name` minLength=1，同名重复=空操作成功、version 不增）；`x-notes` 幂等清单同步。歌谱 v2 契约不变（轨道 `name` 字段本就存在）。
- **后端**：`workstation/music/draft_registry.py` 的 `_COMMANDS`/`_EDIT_COMMANDS`/`_APPLY_DISPATCH` 增加 `rename_track`；仅伴奏轨可改名（主旋律名固定），未知 id 报 `TRACK_NOT_FOUND`，空名由 args 校验报 `COMMAND_ARGS_INVALID`；重命名不触发 events 重算，undo/redo 由通用快照机制覆盖。
- **工具面**：`workstation/protocols/tool_registry.py` 的 `music_edit_score` 描述与命令枚举随契约变为 21 命令；`tests/fixtures/cxfc_core_tools_snapshot.json` 已按当前定义重生成（差异仅 `music_edit_score`）。
- **前端**：`TrackEditor` 铅笔按钮启用内联改名（Enter 保存 / Esc 取消 / 失焦保存），`TracksPanel` 经 `buildRenameTrackCommand` 走统一命令总线；Mock `rename_track` 仅用于测试。
- **校验口径**：`tools/verify_migration.py` 对契约比对增加 `CONTRACT_MODIFIED_ALLOWLIST`（当前仅 `command-protocol.schema.json`，记录 s0601 变更）；新增/修改的测试与 fixture 加入 `MODIFIED_ALLOWLIST`。前端 dist 重建后须重算 `MANIFEST.sha256`。


## 十、变更注记（2026-11-28 收尾，真实用户流程收敛）

> 本节记录「模拟真实用户创作」实测后的改进；与 §九 冲突处以本节为准。

- **契约**：`command-protocol.schema.json` 再升 **1.2.0（MINOR）**，`rename_track.track_id` 语义扩展为「伴奏轨 id 或 `"melody"`」；`score-v2.schema.json` 升 **2.1.0（MINOR）**，新增可选 `melody_name`（`string`/`minLength:1`/无默认值，缺省视为「主旋律」）。两处变更均只增不改，无新错误码。
- **后端**：`_cmd_rename_track` 增 melody 分支（写 `score.melody_name`，同名仍空操作）；`workstation/music/score.py` 内嵌 schema 与契约逐字一致。
- **前端交互口径**：轨道名内联编辑 = **Enter 保存 / Esc 或失焦取消**（不再隐式保存），输入上限 **40 字符**（仅 UI，契约只要求非空）；主旋律行常驻并支持改名；无和弦骨架时 auto 轨与手动编排统一告警（`compose.arrangeNeedsChords`）；轨道空态按 `hasDraft` 区分引导；已移除界面中的内部里程碑编号（原「T6 将提供…」）。
- **本地预览**：`playback.ts` 合成器由 `Tone.Synth` 改为 `Tone.PolySynth(Tone.Synth, …)`——修复「旋律与伴奏同拍起音导致预览整体失败」的真实缺陷；预览仍为草稿试听（非成品音质），PolySynth 上限 32 声部。
- **资源**：新增 `frontend/public/favicon.svg` 并在 `index.html` 声明，消除 404。
- **校验口径**：`tools/verify_migration.py` 的 `CONTRACT_MODIFIED_ALLOWLIST` 增补 `score-v2.schema.json`；`contracts/README.md` 尾部追加 1.2.0 / 2.1.0 注记（保持「标记段前正文逐字节一致」）。
- **证据**：真实后端流程脚本 `frontend/e2e/probe-user-flow.probe.ts`（配 `playwright.probe.config.ts`，opt-in，不在默认 E2E 收集范围）+ `.trae/documents/test_reports/ui_fix_20261128/flow/` 截图与 `flow-summary.json`（`melodyName=主唱`、`consoleErrors=[]`）；变更文档 `20261128_模块4_修复预览同拍失声.md`、`20261128_模块4_作曲交互细节改进.md`。
- **回归实跑**：后端 `774 passed, 2 skipped`（契约子集 203）；前端 typecheck 0 / 单测 32 文件 176 用例 / E2E 20 / build 成功；`verify_migration` PASS；重建 MANIFEST（18480）/checksums（92）/build-info（指纹 b564c35c…）后 `verify_offline --no-smoke` PASS=8 WARN=1 FAIL=0。

## 十一、变更注记（2026-11-28 续，第二轮真实用户流程）

> 本节记录更深剧本实测（和弦/打击乐/循环/快捷键/草稿切换/刷新/英文）后的改进；不改动 §九/§十 既有口径。

- **刷新恢复上次草稿**：新增 `frontend/src/features/compose/lastDraft.ts`（localStorage `vws.compose.lastDraft.v1`，读写 try/catch）与 `useRestoreLastDraft.ts`（`App.tsx` 挂载一次）。行为：`draftId` 变化即记忆；初始为空时载回上次草稿并提示「已恢复上次草稿」；载入前二次确认 store 仍为空（不覆盖用户刚打开的内容）；草稿不存在/请求失败时清理记忆并保持空态。**实现不得在 effect cleanup 取消请求**（StrictMode 双调用会让恢复静默失效），幂等由 `attemptedRef` 保证。
- **主旋律末音符保护**：新增 `features/compose/music/scoreGuards.ts` 的 `isLastMelodyNote()`；`ComposeToolbar` 的 Delete 快捷键与 `InspectorPanel` 的「删除音符」在命中时提示「主旋律至少保留一个音符」，不再发送必然被整谱校验（`melody.minItems=1`）拒绝的 `delete_note`；Mock 的 `delete_note` 同样按该约束返回 `SCORE_VALIDATION_FAILED`。
- **i18n**：`compose.draftRestored` / `compose.keepOneMelodyNote`（zh/en）。
- **探针规范**：`frontend/e2e/probe-user-flow-2.probe.ts` 为第二轮真实后端剧本（opt-in，不在默认 E2E 收集范围）；清理仅删除本次新建草稿（运行前基线差集），严禁删除用户已有草稿。
- **证据**：`test_reports/ui_fix_20261128/flow2/` 截图与 `flow2-summary.json`（`reloadRestored=true`、鼓 volume 80、`rawI18nKeys=[]`、`consoleErrors=[]`）；变更文档 `20261128_模块4_刷新恢复草稿与末音符保护.md`。
- **回归实跑**：后端 `774 passed, 2 skipped`；前端 typecheck 0 / 单测 35 文件 188 用例 / E2E 20 / build 成功；`verify_migration` PASS；MANIFEST 18480 / checksums 92 重建后 `verify_offline --no-smoke` PASS=8 WARN=1 FAIL=0。

## 十二、变更注记（2026-11-28 续，谱面点选 / 低音谱表 / 简谱）

> 本节记录谱面交互与记谱视图的修复；契约零变更（未新增命令与字段）。

- **点选按 VexFlow 实际排版**：`frontend/src/features/compose/staffLayout.ts` 统一「拍位 ↔ x」映射（`getNoteStartX/getNoteEndX/getAbsoluteX` + 幽灵音符补齐 + `mergeTicksByBeat`），`StaffScore` 点击命中按音符真实 x 判定，不再用线性左边界估算；播放指针与和弦标记复用同一映射。
- **低音区可见**：谱号按实际音高自动选择（低音区切低音谱号），行高按音域自适应并撑开 SVG 视口；钢琴等 GM 0–31 音色的低音区和弦不再落到谱行外。
- **简谱视图**：新增 `JianpuScore.tsx` 可编辑数字谱（点数字选中、空白插入、左右拖动改拍位、上下拖动改八度、歌词/和弦），与五线谱共用同一套命令回调；视图选择写 localStorage `vws.score.view`；简谱不参与导出，打击乐以「×」表示。
- **证据**：`.trae/documents/20261128_模块4_谱面点选与低音谱表及简谱.md`；单测 `staffLayout.test.ts` / `jianpuScore.test.tsx` / `staffScore.test.tsx`；E2E `compose-jianpu.spec.ts`；截图 `.trae/documents/test_reports/compose_fix_20261128/`。

## 十三、变更注记（2026-11-28 续，走带 BPM 统一 / 成品试听 / 布局）

> 本节记录「已知限制」清单中 BPM、试听音与时间线高度的修复；与 §十「预览仍为草稿试听」不冲突（本地预览保留，成品为同一走带的另一音源）。

- **契约**：`contracts/command-protocol.schema.json` 升至 **1.3.0（MINOR，只增不改）**，新增第 22 命令 `set_bpm`（args `{draft_id, bpm}`，`bpm` > 0 且 ≤ 400；与当前值相同=幂等空操作，version 不增）。既有命令与错误码不变。
- **后端**：`workstation/music/draft_registry.py` 的 `_COMMANDS`/`_EDIT_COMMANDS`/`_APPLY_DISPATCH` 增加 `set_bpm` → `_cmd_set_bpm`（仅改 `score.bpm`，changed_paths=`["bpm"]`，undo/redo 走通用快照）；参数范围由契约校验，越界报 `COMMAND_ARGS_INVALID`。
- **前端 BPM 单一真相**：走带 BPM 提交经 `buildSetBpmCommand` 走命令总线写回草稿，成功后以服务端快照为准；失败时 `ComposeToolbar` 把走带回退到草稿值。`playback.ts` 删除 `pendingBpm`/`notice`（不再有「停止后生效」的第二套速度），草稿 BPM 变化（命令/撤销/切换草稿）即同步走带。BPM 输入在 UI 侧收敛 30–300（契约 400 供工具面/脚本），**未编辑/等值失焦只回填、不写回**（工具面写入的 400 或分数 BPM 不会被静默改写）。
- **成品试听**：`frontend/src/stores/auditionStore.ts` 记录「草稿 → 最近提交歌曲」（localStorage `vws.compose.masterAudition.v1`）与手动退回标记；`TransportProvider` 按任务 `audio_url` 注入成品源（Mock 模式禁用），`playback.ts` 以 `HTMLAudioElement` 播放并按拍位换算时间（播放/暂停/停止/跳转/循环/结束），走带显示「成品试听」徽标与「回到本地预览」，成品态锁定 BPM 输入。刷新后任务表为空时由 Provider 补拉一次任务状态。
- **布局**：`app/layout/preset.ts` 改为按停靠区高度计算（`computePanelPlacements`）：时间线可见 110–300 px、任务 140–190 px，并显式把任务面板占用叠加进时间线 `initialHeight`（dockview 在参考面板下方新建分组会从参考分组切走空间，旧配置 240−190 实际只剩 50 px）。
- **旧布局迁移**（ASK-20261128-05 人类裁决）：`app/layout/layoutStorage.ts` 的 `LAYOUT_SCHEMA_VERSION` 1 → 2；读到旧信封即 `clearLayout()` 并按默认预设重建、立即保存新几何，同时提示「布局预设已更新」。代价是升级用户的自定义面板比例与关闭状态不保留；不得以静默方式重复触发该提示。
- **i18n**：新增 `compose.masterBadge` / `compose.masterHint` / `compose.masterBpmLocked` / `compose.backToPreview`，更新 `compose.previewHint`，删除 `compose.pendingBpm`（zh/en）。
- **证据**：`.trae/documents/20261128_模块4_走带BPM统一与成品试听.md`；真实后端探针 `.trae/documents/test_reports/ui_fix_20261128/{bpm-master-1080.png,master-audition-1080.png,layout-*.png}`；教程 `docs/操作教程-CX-VoiceWorkStation.html` 已更新第 3/8 章并重建 28 图。

## 十四、变更注记（2026-11-28 续，SeedVC 真实安装与推理打通）

> 本节记录 Seed-VC 引擎从「未就绪」到「GPU 真实推理通过」的边界；契约零变更（仅适配器实现与本地安装）。

- **安装事实**：引擎根为项目外 `%APPDATA%\CX-VoiceWorkStation\engines\seed-vc\`（`config.json` 的 `svc.engine_root`），源码为 commit `51383efd921027683c89e5348211d93ff12ac2a8` 的 tarball（无 `.git`）；venv 必须 **Python 3.12**（torch 2.4.0 无 cp314 wheel），torch 装 **2.4.0+cu124**（CPU torch 单步约 600s，不可用于验证）；权重与 rmvpe/campplus/BigVGAN/whisper-small 均落在 `checkpoints/` 与 `checkpoints/hf_cache/`，`engine.json` 由 `tools.svc_engines.base.write_manifest` 生成。
- **适配器三处修正**（`workstation/services/svc/seedvc.py`）：①显式 `--checkpoint` 时必须同时传 `--config`（同目录 `config_dit_mel_seed_uvit_whisper_base_f0_44k.yml`），否则上游 `open(None)` 崩溃；②辅助模型已缓存时子进程环境设 `HF_HUB_OFFLINE/TRANSFORMERS_OFFLINE/HF_HUB_DISABLE_XET`；③上游 `--output` 是**目录**，`infer()` 用 `svc-results/.<stem>.seedvc/` 临时目录承接，成功后取最新 `vc_*.wav` 归一为 `seedvc_<8hex>.wav`，失败/超时清理临时目录。
- **验证口径**：`GET /api/svc/engines` 中 seedvc `ready=true`；真实推理 `POST /api/svc/infer` 返回 `success`，产物可经 `/api/audio-files/svc-results/...` 200 下载；单测 `tests/test_svc_seedvc.py`（14 例）。
- **仍属未实跑**：`yingmusic` 未安装、`sovits_svc` 依赖的外部引擎目录不存在、`fp16=true` 路径未验证。
- **临时缓存口径**：`vendor/engine-cache/`（本轮下载缓存 ≈3.9GB）按 ASK-20261128-06 人类裁决**保留并忽略**，已加入 `.gitignore`；不得把它当交付物。安装器自身仍只支持 `git clone`，本机会重现 F21。
- **待观察风险（GN-004 登记）**：`SeedVCEngine.probe()` 不校验 checkpoint 同目录的 config 文件是否存在，缺 config 时仍可能 `ready=true`，直到推理才以 `open(None)` 崩溃（映射 502）；产物归一失败时 `shutil.move` 的 `OSError` 被吞，只报「未生成产物」。
- **证据**：`.trae/documents/20261128_模块2_SeedVC引擎安装与配置参数.md` 第五章（安装资产表 + 推理结果 + 未实跑项）。

## 十五、变更注记（2026-11-29，YingMusic-SVC 真实安装与推理打通）

> 本节记录 YingMusic-SVC 从「未就绪」到「GPU 真实推理通过」的边界；契约零变更（仅适配器实现、安装插件模板与本地安装）。

- **安装事实**：引擎根为 `%APPDATA%\CX-VoiceWorkStation\engines\yingmusic-svc\`；源码为 commit `4974a80c6044c4557059548409379f6365129f88` 的 gh-proxy tarball（无 `.git`）；venv 必须 **Python 3.12**，torch **2.4.0+cu124**（复用本机已缓存 wheel）；主权重 `checkpoints/YingMusic-SVC-full.pt`（731,683,240 B，sha256 `8e4b83e1…7c6054`）；辅助模型 rmvpe/campplus/BigVGAN/whisper-small 复用 Seed-VC 已验证缓存（`checkpoints/models--*` + `checkpoints/hf_cache/`），不重复下载。
- **依赖收窄口径**：只装推理路径 16 个第三方包（torch/torchaudio/dac/einops/huggingface_hub/librosa/matplotlib/munch/numpy/onnxruntime/pyworld/scipy/soundfile/tqdm/transformers/yaml）；`accom_separation/`（beartype/bitsandbytes/hyper_connections/sageattention）仅 `--accompany` 需要，本服务不传，不装。
- **适配器修正**（`workstation/services/svc/yingmusic.py` + `tools/svc_engines/yingmusic.py`）：①`args_template` 必须显式携带 `--checkpoint/--config/--expname/--cuda/--fp16`（上游 argparse 全无默认值，缺一项启动即崩）；②新增 `{checkpoint}/{config}/{cuda}/{fp16}` 引擎级占位符，分别取 `weights[0].path`、`<engine_dir>/configs/YingMusic-SVC.yml`、`device` 推导的 GPU 序号与 fp16 开关；③`probe()` 在模板引用 `{config}` 时校验配置文件存在；④`--expname .` 让产物落 `outputs/` 顶层，复用既有基线快照收集；⑤辅助模型缓存存在时子进程置 `HF_HUB_OFFLINE/TRANSFORMERS_OFFLINE/HF_HUB_DISABLE_XET`，否则 `hf_hub_download` 对 `huggingface.co` 发 HEAD 会挂死（实测 7 分钟无产物）。
- **引擎目录解析口径（重要）**：安装器 `write_manifest` 按 `svc.engine_root`（AppData）落盘，而 `yingmusic` 适配器 `_engine_dir` 优先 `resolve_engine_dir`（`svc.engines.<id>.dir`，契约默认值为项目相对 `engines/yingmusic-svc`）；`engine_root` 指向项目外时两者分叉，表现为「清单已装但读不到」。现由适配器**回退**兜底：首选目录无 `engine.json` 时改用 `engine_root/<dir_name>` 并打一次 warning（`seedvc` 直接走 `engine_root_dir`，无此问题）。新增引擎时必须确认这两条解析路径最终指向同一目录。
- **验证口径**：`GET /api/svc/engines` yingmusic `ready=true`；`POST /api/svc/infer`（engine=yingmusic）返回 `success`，产物 `svc-results/yingmusic_<8hex>.wav` 可经 `/api/audio-files/svc-results/...` 200 下载；定向单测 `tests/test_svc_yingmusic.py` 31 例（含模板必填参数钉死、CPU 拒绝、离线判据、归一错误映射、目录回退）。
- **仍属未实跑**：`--accompany` 伴奏混合、`timbre_shifter`（死配置，全仓无代码读取）、fp16 响度/削顶主观核验、`sovits_svc`（外部引擎目录不存在）。
- **GN-004 登记的可观察项（未修）**：成功推理不写 `logs/svc/*.log`（`seedvc` 有、`yingmusic` 无，事后无法回查命令/RTF/GPU）；`_config_path` 硬编码 `configs/YingMusic-SVC.yml` 未走配置；产物为 32-bit float wav（同 seedvc）；`outputs/` 失败残留无 TTL 清理。
- **证据**：`.trae/documents/20261129_模块2_YingMusic引擎安装与验证.md`（§2.3 源码实读表、§2.4 依赖收窄、§2.5 适配器实修、第五章结果）。

## 十六、变更注记（2026-11-29，全项目审查问题修复收口）

> 本节记录 `docs/项目审查报告-20261128.md` 的 P0/P1 修复后的边界；与上文冲突处以本节为准。逐条判定见 `.trae/documents/20261129_模块0_审查问题修复复核.md`。

- **安全边界（新增/收紧）**：
  - `workstation/main.py` 的 `local_only_guard`：`Host` 非白名单（回环 / 绑定地址 / CORS 来源主机名 / `CXO_VWS_ALLOWED_HOSTS`）→ **400**，不进路由；`Origin` 非「与本次请求同源」且不在 `cors_origins` → **403**；写方法缺 token **只记录不阻断**（人类裁决 C，`_MISSING_TOKEN_LOG_CAP=512` 去重）。
  - SVC 推理入口（`api/svc.py` + `protocols/tool_registry.py`）统一注入 `allowed_audio_root`（`data/` 根）并对 `audio_path`/`reference_audio_path` fail-closed 校验（`SVC_AUDIO_PATH_INVALID`）；CXFC `duet_submit` 与 REST 共用 `security_utils.resolve_input_audio_path`。
  - 草稿读/写/删共用同一 id 断言（`^[0-9a-f]{32}$` + realpath 包含），非法 id 表现为「不存在」且不触盘；`/api/voice-refs/import` 移入 `asyncio.to_thread`。
- **契约**：`command-protocol` 1.4.1 / `enginepack-lock` 1.1.0 / `audio-project` 1.1.0（见 §7.4 末条）；`public/` 与 `.trae/rules/` 零改动。
- **新增能力**：`GET /api/music/tasks`（最近任务列表，字段与 `{song_id}` 详情同源）；`/api/audio-files` 增播放侧类别 `voice_refs`（A/B 产物可播，默认聚合**不含**该类以保持 13#5 口径）；音频工程乐观并发（`revision` + `ETag` + `If-Match` + 412 `PROJECT_CONFLICT`）。
- **前端边界**：`App.tsx` 错误边界兜渲染异常；时间线保存单飞 + 引用比对 + 撤销栈（深度 10）+ 切工程/关页保护；冲突三态裁决（保留本地 / 二次确认加载远端 / 强制覆盖）；谱面锚点统一为**全局绝对拍位**、命中为二维（dx/dy），拖动仅纵向超阈值才改音高；Mock 支持草稿导出二进制与命令语义对齐。
- **桌面**：启动时接 `recoverInterruptedApply`（`appDir` 与 Updater 同源）；更新器 `configPath` 走用户配置；`open-dir` 调 `shell.openPath`；状态页「检查更新/下载」并把 `reason`/`code` 原样渲染；公钥顺序 env → `resources/update-pubkey.pem` → config；数据根恢复只广播不自动跳转。
- **交付门禁**：`MANIFEST.sha256` 覆盖 `workstation/ contracts/ deploy/ desktop/ frontend/src/ frontend/e2e/ tests/ tools/ vendor/ frontend/dist`（**18859 条**）；提交前必须 `tools/build_offline_manifest.py --check` 退出 0（只校验三份清单是否过期，不等价于 `verify_offline` 全量）。
- **未实跑（不得记 PASS）**：NSSM 真实安装/非特权账户 ACL、Docker 非 root 运行（daemon 不可用）、双标签页真实并发保存、A/B 真实播放、VexFlow 附点/读屏视觉、真实 `MediaRecorder.onerror`；P2/P3 约 290 条整体未开工。
- **证据**：`.trae/documents/20261129_模块*.md`（逐批变更）、`.trae/documents/test_reports/frontend_gate_20261129_*/`（三重闸）、`.trae/documents/test_reports/review_20261129/verify_offline_final.log`。
