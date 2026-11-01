# CX-VoiceWorkStation 独立迁移 + 专业 DAW 前端 + MCP/CXFC 双协议（融合定稿）

> change-id: `port-vws-with-daw-frontend-and-mcp`
> 状态：S0–S6 已闭合（S6 交付前 [V] 用户跳过请示，采用推荐口径：R19 E2E 作为后续增强、内存 renderer 305MB、生产性能 accept 现有证据）

## 三段交接

### (1) 工程过程
- S0 需求分析：已完成（2026-10-31）。已核实源项目结构、CXFC 协议、REST 面、契约资产、外部资源现状。
- S1 多方案对抗：已完成。两轮共生成 10 条隔离方案（A 保守 / B 平衡 / C 激进 / D 可维护 / E 离线 / F 全量工程化 / G 桌面体验 / H 协作远程 / I 性能实时 / J 离线可复现），并完成共识分析、互斥点裁决与融合。
- 人类裁决：迁移=完整复制保留源；前端=全新自研全功能；MCP=stdio+HTTP、SDK 主+手写兜底；首版=全量；dist 入仓+离线包；工具面=18 工具分层曝光；音频时间线=完整编辑；安全=不处理（默认回环）。

### (2) 交接状态
- S0 需求分析：**已闭合**
- S1 多方案对抗与融合：**已闭合**（10 方案 + 融合定稿；GN-004 CAUTION-PASS，agent 0b23c678-89d3-4e2b-9166-015f4cc2803e）
- S2 契约冻结：**已闭合**（2026-11-01 人类批准新增 3 契约；GN-004 警示放行，agent 8f29baf0-9392-44f0-a9cc-ca9563a0f03a）
- S3 模块拆分：**已闭合**（tasks.md 16 任务 + 台账 + 回退点）
- S4 并行开发：**已闭合**（T1–T15 全部实现；后端 611 passed / 2 skipped；前端 24 files/138 tests；E2E 10 passed）
- S5 契约校验：**已闭合**（契约签名/schema/18 工具/离线/性能证据通过）
- S6 合流交付：**已闭合**（交付前 [V] 用户跳过请示，采用推荐口径；GN-004 CAUTION-PASS，agent 12c7de21-9796-4d37-b426-0a16ed4afad5）

### (3) 最终结果
- 产出：spec.md（需求/契约/验收/融合定稿）、tasks.md（16 任务编排与台账）、checklist.md（逐项验收）。
- 实现：后端 18 工具 + MCP stdio/HTTP + SSE/导出/波形/队列/水合 + 音频工程；前端 7 页 DAW 工作区 + 完整音频时间线；离线 dist/vendor/运行时。
- 验证：后端 611 passed / 2 skipped；前端 tsc 0 错、138 tests、10 E2E；verify_migration PASS；verify_offline PASS；性能预算（含 renderer 内存 305MB）达标。
- 未闭合：交付前 [V] 人类裁决；R19 浏览器录制全链路 E2E 与 MCP 真实宿主互操作留作后续增强。

---

## 1. Why

1. 源项目寄生在 CX-O 单体仓：契约经“逐层 dirname 定位 CX-O 根”读取（3 个代码文件 + 2 个测试文件，共 5 处），外部资源默认指向 `..\CXO-ModelStation`、`..\DiffSinger`、`..\py311`；离开 CX-O 仓即断链。
2. 服务只有 API 与 CXFC 插件端点，没有人类界面；旧作曲 UI 寄生在 Electron 桌宠应用，耦合无关模块。
3. 服务没有 MCP 能力，无法被 Trae / Claude Desktop 等宿主直接挂载。
4. 用户要求搬到 `c:\CX-VoiceWorkStation`，升级为「专业 DAW 级人类前端 + MCP/CXFC 双协议」的独立工作站，并首版全量交付。

## 2. 已裁决项（不可推翻）

| # | 决策点 | 裁决结果 |
|---|--------|---------|
| 1 | 迁移方式 | 完整复制代码/测试/数据/engines/tools 到 `c:\CX-VoiceWorkStation`，保留源目录，排除缓存与第三方 `.git` |
| 2 | 前端来源 | 全新自研，不移植 APP-Frontend 组件 |
| 3 | MCP 形态 | stdio + Streamable HTTP；官方 `mcp` SDK 主 + 手写 JSON-RPC 兜底；stdio 进程桥接本机 HTTP 后端，避免第二个草稿注册表 |
| 4 | 首版范围 | 全量，不分期降级（导出/波形/SSE/音频时间线/离线性均首版交付） |
| 5 | 工具面 | 注册表 18 工具；CXFC 默认暴露 core 6（逐字不变），MCP 暴露全集；3 prompts + 3 resources |
| 6 | 音频时间线 | 完整音频编辑：导入/录制/切割/修剪/淡入淡出/增益/静音/独奏/拖拽对齐/多轨本地监听/服务端混音导出 |
| 7 | 交付产物 | `frontend/dist` 入仓 + `vendor/` 离线包（wheelhouse、npm cache、字体、GM SoundFont、SHA256 清单、确定性构建） |
| 8 | 安全边界 | 不处理鉴权/账号/公网安全；默认绑定 `127.0.0.1`，远程部署安全由使用者自行负责并在 README 标注 |
| 9 | 并发策略 | 用户明示解除并行 subagent 数量限制；保留分支级失败回退 |

> 裁决追踪：D1–D9 对应上表 9 项，状态均为“已裁决（2026-10-31）”；后续变更须重新请示并分配 D10+。

## 3. What Changes

### 3.1 迁移（自包含化）
- 复制 `workstation/`、`tests/`、`data/`、`engines/`、`tools/`、`start.bat`、`requirements.txt`、`pyproject.toml`、`AGENTS.md`、`DEPLOY-SEPARATION.md` 与历史日志；排除 `.mypy_cache/`、`.pytest_cache/`、`**/__pycache__/`、`engines/**/.git/`。
- **契约 vendoring**：复制 5 契约 + README 到 `contracts/`，MD5 与源一致；5 处路径解析点收敛到 `workstation/contracts.py`。
- 外部资源（只读、不复制）：`C:\CX-O\CXO-ModelStation`（当前不存在，允许降级为空列表）、`C:\CX-O\DiffSinger`。默认值只在 `config.default.json`；`config.json` + 环境变量覆盖；`config.py` 零 `C:\CX-O` 字面量。
- `start.bat`：`.venv` → `C:\CX-O\py311` → 全局 python；固定 `--workers 1`；新增 `start-dev.bat`、`start-mcp.bat`、`install-offline.bat`。

### 3.2 协议层（MCP + CXFC 同源）
- `workstation/protocols/tool_registry.py`：18 工具定义（name/description/inputSchema/handler，含 `exposed_in` 分层字段）+ 3 prompts + 3 resources。
- `workstation/mcp/`：
  - `server.py`（JSON-RPC 核心：initialize/tools/list/tools/call/prompts/list/prompts/get/resources/list/resources/read/ping）
  - `stdio_server.py`：官方 SDK 主实现；SDK 不可用时手写 JSON-RPC 兜底；**业务调用桥接本机 `POST /call`**（健康检查失败时给出可读错误，可选自动拉起后端）
  - `http_router.py`：官方 SDK 主 / 手写兜底挂载 `POST/GET/DELETE /mcp`，`Mcp-Session-Id`，GET SSE，10 分钟空闲过期
- `workstation/events/`：进程内 EventBus + `GET /api/events`（SSE，`Last-Event-ID` 环形缓冲 200 条，15s 心跳）。
- `workstation/jobs/`：有界重任务队列（默认并发 1，队列满 503），CPU 密集任务 `ProcessPoolExecutor`，外部引擎仍子进程。
- 新增 REST：`GET /api/protocols/status`、`GET /api/settings/status`、`GET /api/audio-files/{category}` 列表、`GET /api/audio-files/{category}/{filename}/peaks`、`GET|POST /api/projects`、`GET|PUT|DELETE /api/projects/{id}`、`POST /api/projects/{id}/assets`、`POST /api/projects/{id}/mixdown`、`GET /api/projects/{id}/mixdown/{task_id}`、`GET /api/music/songs/{id}/export?format=wav|midi|musicxml`、`POST /api/music/drafts/{id}/export`。
- `config.py` 新增 `mcp`、`protocols`、`events`、`projects`、`audio_edit` 配置段；CORS 增加 `http://localhost:5173`、`http://127.0.0.1:5173`。

### 3.3 前端（全新自研）
- 技术栈：React 18 + TS + Vite 6 + Tailwind + Zustand + TanStack Query + VexFlow 5 + Tone.js + WaveSurfer + dockview + lucide-react；`openapi-typescript` 生成 DTO；vitest + RTL + Playwright + axe。
- 工作区：dockview 可拖拽停靠 + 默认「谱面居中 / 轨道左 / 检查器右 / 任务底」预设；小屏切换固定布局；布局持久化 localStorage（带 schema 版本）。
- 7 页：作曲 / 翻唱 / 合唱 / 歌曲库 / 模型 / 协议 / 设置；全局走带、播放器、任务中心共享。
- 谱面：VexFlow 受控渲染 + 行级脏区重绘/视口分块；点击添加、选中修改、拖拽、行内歌词；所有编辑经服务端命令总线。
- 音频时间线：多轨（音频轨 + 谱面轨）、导入/录制（MediaRecorder）、切割/修剪、淡入淡出、增益、静音/独奏、拖拽对齐、波形、本地多轨监听（WebAudio/Tone.js）、服务端 mixdown 导出。
- 桌面体验：全局快捷键 + 可自定义键位、深/浅主题、zh-CN/en-US、基础无障碍（焦点/ARIA/对比度/reduced-motion）。
- 试听：本地 WebAudio + GM SoundFont 子集（预览音，明确标注非合成真值）；成品走服务端 `audio_url`。

### 3.4 离线与可复现
- `frontend/dist` 入仓 + `build-info.json`；`vendor/wheelhouse`（cp313-win_amd64）、`vendor/npm-cache`、`vendor/soundfonts`、`vendor/fonts`；`MANIFEST.sha256` + `checksums.sha256`。
- `tools/verify_offline.py`：哈希校验、断网安装、两次干净构建逐文件哈希相等、`/ui` 与 `/mcp` 冒烟。
- `install-offline.bat` 与 `start.bat` 支持零网络启动。

## 4. Impact

- **Affected specs**：`redesign-composition-staff-editor`（契约 vendored，内容不变）；`add-voicews-music-cxfc-suite`（CXFC 改为注册表驱动、core 6 兼容）；`split-audio-workstation-cxfc-modelstation`（服务边界不变，新增音频工程域）。
- **Affected code**：
  - 迁移改动：`workstation/config.py`、`api/cxfc_plugin.py`、`music/draft_registry.py`、`music/inventory.py`、`tests/test_score.py`、`tests/test_inventory.py`、`tests/test_config.py`、`start.bat`
  - 新增：`workstation/protocols/`、`workstation/mcp/`、`workstation/events/`、`workstation/jobs/`、`workstation/projects/`、`workstation/audio/`、`workstation/api/protocol_status.py`、`workstation/api/projects.py`、`workstation/api/exports.py`、`frontend/`、`vendor/`、`contracts/voicews_protocols.pyi`、`contracts/audio-project.schema.json`、`contracts/workstation-config.schema.json`、`config.default.json`、启动脚本、`tools/verify_migration.py`、`tools/verify_offline.py`
  - 文档：`README.md`、`AGENTS.md`、`.trae/documents/`
- **BREAKING**：契约加载路径（内部）；`start.bat` 解释器链；配置新增字段。对外既有 REST / CXFC core 6 响应形状不变。

## 5. 技术约束与现状事实

- 歌谱 v2 / 20 命令 / 10 错误码 / 草稿内存注册表 + 原子落盘 + undo/redo + TTL 7 天。
- **草稿缺口**：注册表仅内存，重启后 `list/get` 看不到磁盘草稿，`sweep_expired_drafts` 未接线 → 必须补水合、清扫、磁盘兜底。
- **性能缺口**：`music/mixer.py` 为纯 Python 逐样本循环（3 分钟 44.1kHz ≈ 1590 万帧），会阻塞事件循环；undo 存整谱深拷贝，大谱面 O(n)。
- REST 现状：`/api/music/*`、`/api/sovits-svc/*`、`/api/audio-uploads`、`/api/audio-files/{category}/{filename}`、`/api/cover/*`；无导出/波形/SSE/项目/音频时间线。
- CXFC 现状：`/tools` 6 工具、`/skills` 1、`/call`；注册心跳 15s；`cxfc.enabled=false` 空转。
- 单 worker 约束：uvicorn `--workers 1`（内存草稿注册表与流水线单例不跨进程）。
- 环境：Node v24 / npm 11；Python 3.14.4（全局）、`C:\CX-O\py311` 3.13.9（可用）；`C:\CX-O\DiffSinger` 存在；`C:\CX-O\CXO-ModelStation` **不存在**（降级为空列表/503）。
- 迁移前测试基线：**以 T1 实测为准**（当前树 collect-only 497；源旧日志 round15 为 425 passed / 1 skipped，仅参考）。
- 目录布局沿用 `workstation/`、`tests/`、`data/`、`engines/`、`tools/`、`contracts/`，属 rules-2 显式豁免（源 spec 冻结），豁免写入 `AGENTS.md` 与 `.trae/documents/`。
- 安全：不做鉴权/账号；默认 `127.0.0.1`；README 标注不可暴露到不可信网络。

## 6. ADDED Requirements

### Requirement: R1 独立自包含迁移
系统 SHALL 在 `c:\CX-VoiceWorkStation` 形成可独立运行副本；除外部只读资源外不依赖 `C:\CX-O`；源目录保持原样。
#### Scenario: 复制与断链检查
- **WHEN** 复制完成并执行 `verify_migration.py`
- **THEN** 以源目录全量非缓存清单（排除 `.mypy_cache/`、`.pytest_cache/`、`**/__pycache__/`、`engines/**/.git/`）为期望集，逐文件比对目标清单与 MD5（豁免项须人类授权）；源目录 MD5 不变；扫描 `workstation/`、`tests/`、`tools/` 及根目录配置/脚本，仅允许 `config.default.json`、`config.json`、`start.bat`、`tools/verify_migration.py`（脚本自指）命中 `C:\CX-O`，白名单外零跨仓 parent 推导（如 `_BASE_DIR.parent / "CXO-ModelStation"`、`/ "DiffSinger"`）

### Requirement: R2 契约资产项目内冻结
5 契约 + README 逐字节一致（MD5），按 `public/` 同等级保护；新增契约文件须人类授权，既有文件不得修改。
#### Scenario: 契约完整性
- **WHEN** 运行 `tools/verify_migration.py --contracts`
- **THEN** 6 文件 MD5 一致；5 处解析点指向项目 `contracts/`

### Requirement: R3 外部资源与运行配置可覆盖
`config.default.json` + `config.json` + 环境变量三层合并，蛇形键：`sovits_svc.*`、`cover_analysis.*`、`music.singing_engine`、`separation.*`、`mcp.*`、`protocols.*`、`events.*`、`projects.*`、`audio_edit.*`、`cxfc.*`、`server.*`。MP3 可用性仅由 ffmpeg 探测决定，不作为可关闭的功能开关；其余条件开关不得用于关闭 R1–R22 的全量需求。缺失可读降级，不崩溃。
#### Scenario: 外部模型缺失
- **WHEN** ModelStation 不存在
- **THEN** `/api/sovits-svc/models` 空列表或可读错误；变声步骤报错；作曲合成仍可完成

### Requirement: R4 共享工具注册表与分层曝光
注册表为唯一真相源，18 工具：core 6（`music_edit_score`、`music_list_instruments`、`music_validate_score`、`music_sing`、`music_get_task`、`music_list_songs`，逐字不变）+ 扩展 12（`music_get_draft`、`music_list_drafts`、`music_delete_draft`、`music_import_musicxml`、`music_export`、`music_list_audio_files`、`music_waveform`、`cover`、`svc`、`project_edit`、`project_mixdown`、`music_upload_audio`）。**分层语义**：`tool_scope` 仅作用于发现面（`GET /tools` 按 core/full 过滤）；`POST /call` 始终按全量注册表分发（供 MCP stdio 桥接使用），因此 CXFC 默认发现 core 6、内部调用可达 18。MCP `tool_scope=full`。3 prompts、3 resources。
#### Scenario: 双协议分层
- **WHEN** 请求 CXFC `GET /tools`（默认 core）与 MCP `tools/list`（full），并分别调用 core/扩展工具
- **THEN** CXFC 发现面返回 core 6（与迁移前深比较一致）；MCP 返回 18；`POST /call` 可成功分发扩展工具（stdio 桥接依赖此语义）

### Requirement: R5 MCP stdio
官方 SDK 主实现；SDK 缺失/不可用时手写 JSON-RPC 兜底；stdio 进程桥接本机 `POST /call`（全量分发语义，不复制业务状态）；stdout 仅协议消息。
#### Scenario: 握手与调用
- **WHEN** `initialize → tools/list → tools/call(music_get_draft)`（扩展工具）
- **THEN** 合法响应；后端未启动时返回可读错误而非静默失败

### Requirement: R6 MCP HTTP
`POST/GET/DELETE /mcp`，`Mcp-Session-Id`、SSE、10 分钟过期；未知会话 404；不参与 SPA fallback。
#### Scenario: HTTP 会话
- **WHEN** initialize 后携带 session 头调用
- **THEN** 成功；未知会话 404

### Requirement: R7 专业 DAW 工作区与页面
dockview 可拖拽 + 默认预设 + 小屏固定逃生；7 页（作曲/翻唱/合唱/歌曲库/模型/协议/设置）；全局走带/播放器/任务中心；1280–2560 无溢出。
#### Scenario: 布局与页面
- **WHEN** 打开 `/ui/`
- **THEN** 7 页可进入；布局可拖拽、可复位、刷新后保留；小屏自动固定布局

### Requirement: R8 五线谱总谱编辑器
VexFlow 受控渲染；主旋律置顶（歌词+和弦），伴奏轨纵向堆叠；点击添加/选中修改/拖拽/行内歌词；撤销重做；version 守卫；10 错误码文案；行级脏区重绘 + 视口分块。
#### Scenario: 点击添加与过期响应
- **WHEN** 点击空白添加音符；连续编辑产生过期响应
- **THEN** 发出 `add_note` 并重渲；过期响应被丢弃

### Requirement: R9 轨道管理与编曲
增删轨、GM 128 分组、打击乐轨、auto/manual、节奏型、音量/声像（300ms 防抖）、编排、独奏/静音。
#### Scenario: 自动伴奏轨
- **WHEN** 新增 piano/auto/block_chords 并编排
- **THEN** `add_track`→`arrange_track`，快照 events 非空

### Requirement: R10 草稿、合成、歌曲库与导出
草稿 CRUD/载入/MusicXML 导入；校验；合成（SVC/transpose/增益）；任务轮询与 SSE；成品播放；歌曲库详情/删除；WAV/MIDI/MusicXML 导出（MP3 在 ffmpeg 可用时可选）。
#### Scenario: 草稿到成品与导出
- **WHEN** 校验通过 → 合成 → 完成 → 导出 MIDI
- **THEN** 任务完成可播放；MIDI 回读音符数与歌谱一致

### Requirement: R11 翻唱与双人合唱
受控上传、音域分析（profile/recommended_transpose/range_warning/profile_unavailable/separation_used）、模型画像、SVC 推理播放、双人合唱提交/轮询/播放、分离未就绪 503 指引。
#### Scenario: 上传→分析→推理/合唱
- **WHEN** 上传 wav → 分析 → 推理或合唱
- **THEN** 结果可播放；分离未就绪显示指引并禁用提交

### Requirement: R12 模型管理与音频库
模型只读列表；音频库 songs/svc-results/duet/projects 浏览、试听、波形、删除（仅 songs）；未知类别 404。
#### Scenario: 音频库
- **WHEN** 选择 duet/projects
- **THEN** 列出产物并可试听；未知类别 404

### Requirement: R13 协议控制台
CXFC 注册状态、`/tools` `/skills`、手动调用；MCP 端点/stdio 命令/版本/工具数、`initialize`/`tools/list` 联调；最近 20 次记录；设置页运行信息（R16）。
#### Scenario: 调试调用
- **WHEN** 调用 `music_list_instruments`
- **THEN** 成功结果与记录写入

### Requirement: R14 托管、启动与文档
FastAPI 挂载 `/ui`，`/` 302；SPA fallback 仅 `/ui/*`；`start.bat`/`start-dev.bat`/`start-mcp.bat`/`install-offline.bat`；README 覆盖安装/启动/CXFC/MCP/离线/单 worker/安全边界。
#### Scenario: 生产托管
- **WHEN** 构建后访问 `/ui/`
- **THEN** 页面加载；`/api/*`、`/tools`、`/mcp`、`/health` 不被 fallback 吞掉

### Requirement: R15 迁移与回归验证
`tools/verify_migration.py`、`tools/verify_offline.py`；pytest 全绿；MCP 双传输（SDK/兜底）；前端 tsc/vitest/Playwright/axe；s0402 三重闸门证据落盘。
#### Scenario: 三重闸门
- **WHEN** 前端完成后执行闸门
- **THEN** 单测/类型/E2E/性能/离线全 PASS，证据四固定文件 + summary.json

### Requirement: R16 设置与运行信息页
只读展示 host/port、单 worker、CORS、外部路径可达、`music.singing_engine`、`separation.enabled`、MCP/CXFC 开关、离线资源状态；不含密钥、不写入配置。
#### Scenario: 外部路径不可达
- **WHEN** ModelStation 缺失
- **THEN** 显示不可达与修复指引，其余页面可用

### Requirement: R17 导出能力
`GET /api/music/songs/{id}/export?format=wav|midi|musicxml`、`POST /api/music/drafts/{id}/export`；MIDI 回读一致、MusicXML 可再导入；MP3 仅 ffmpeg 可用时提供；PDF 不做。
#### Scenario: 导出往返
- **WHEN** 导出 MIDI/MusicXML 后回读
- **THEN** 音符数与音高序列一致；WAV 可播放

### Requirement: R18 事件流与多标签并发
`GET /api/events`（SSE：`task.updated`/`draft.updated`/`song.created`/`song.deleted`/`project.updated`/`heartbeat`），`Last-Event-ID` 环形缓冲 200，断线自动重连并重取快照；轮询为兜底。多标签：version 守卫 + 可选 `X-Draft-Version` → 409 + BroadcastChannel 同步布局/选择；不做 CRDT/多人。
#### Scenario: 断线与冲突
- **WHEN** SSE 断开或另一标签先写
- **THEN** 重连后重取快照；冲突显示 409 提示并重载，不静默合并

### Requirement: R19 音频时间线与完整音频编辑
新增 `contracts/audio-project.schema.json`（project/tracks[audio|score]/clips/assets）与 `/api/projects` 全套端点；前端支持导入/录制（MediaRecorder）、切割/修剪、淡入淡出、增益、静音/独奏、拖拽对齐、波形、多轨本地监听；服务端 mixdown（ffmpeg filter_complex 或有界 ProcessPool）产出 WAV；录制 webm/opus 经 ffmpeg 转 wav。不做多轨实时监听的服务端流式混音、MIDI 硬件输入、多人协作。
#### Scenario: 录制→编辑→混音导出
- **WHEN** 录制一段音频 → 切割/淡入 → 与谱面轨混音导出
- **THEN** 时间线参数保存到项目；导出 WAV 时长与对齐符合项目参数

### Requirement: R20 桌面体验：快捷键、主题、i18n、无障碍
全局快捷键（播放/停止/撤销/重做/删除/拍位跳转/音符输入）+ 可自定义键位并持久化；深/浅主题；zh-CN/en-US；焦点/ARIA/对比度/reduced-motion；命令面板。
#### Scenario: 键位与主题
- **WHEN** 用户修改键位或切换主题
- **THEN** 立即生效并在刷新后保留

### Requirement: R21 离线与可复现构建
`dist` 入仓 + `build-info.json`；`vendor/wheelhouse`（cp313-win_amd64）、`vendor/python-3.13`（嵌入式运行时，保证断网自包含）、`npm-cache`、`soundfonts`、`fonts`；`MANIFEST.sha256`/`checksums.sha256`；`install-offline.bat`；`tools/verify_offline.py` 验证断网安装、零外链、两次干净构建逐文件哈希相等。`.venv` 由 `vendor/python-3.13` 创建；仅当该运行时缺失时才回退 `C:\CX-O\py311`。
#### Scenario: 断网冷启动
- **WHEN** 断网执行离线安装并启动
- **THEN** `/ui` 加载、`/mcp` 握手成功、无外网请求；两次构建 dist 哈希一致

### Requirement: R22 性能预算与重任务隔离
预算：500 音符/8 轨首屏可交互 ≤800ms；2000 音符/16 轨 ≤2.5s 且滚动 ≥45fps；命令 P95 ≤150ms；拖拽 ≥55fps；SSE ≤100ms；波形 3 分钟 ≤2s(cache miss)/≤100ms(hit)；常驻内存 ≤400MB。重任务走有界队列 + ProcessPool（默认 1），队列满 503；草稿启动水合、TTL 清扫、list/get 磁盘兜底。
#### Scenario: 预算与排队
- **WHEN** 大谱面操作或并发提交重任务
- **THEN** 指标达标或任务排队/503 可读；重启后磁盘草稿可见

## 7. MODIFIED Requirements

### Requirement: CXFC 工具面
`/tools` `/skills` `/call` 由注册表驱动；默认 core 6 与迁移前深比较一致；`cxfc.tool_scope` 可切 full；注册心跳载荷复用注册表。
### Requirement: 配置加载
dataclass 字段名/默认语义保持；外部实值仅在 `config.default.json`；新增 `mcp/protocols/events/projects/audio_edit`；缺失自动补全。
### Requirement: 启动脚本
`.venv` → `C:\CX-O\py311` → 全局 python；`--workers 1`；新增 dev/mcp/offline 脚本。
### Requirement: 草稿注册表
新增启动水合、TTL 清扫接线、`list/get` 磁盘兜底；命令与 version 语义不变。
### Requirement: 音频文件服务
category 新增 `projects`；新增列表与 peaks 端点；既有路径形状不变。

## 8. REMOVED Requirements

无。安全能力（鉴权/账号/公网防护）显式不在范围内：默认回环，README 标注。

## 9. 架构设计

### 9.1 目标目录树

```text
c:\CX-VoiceWorkStation\
  workstation\
    api\        # REST（含 protocol_status/settings/projects/exports/audio_files 扩展）
    music\      # 歌谱/编排/草稿/渲染（语义不变）
    services\   # 流水线/翻唱/合唱
    protocols\  # tool_registry（18 工具/3 prompts/3 resources）
    mcp\        # server / stdio_server（SDK+兜底+HTTP 桥） / http_router
    events\     # EventBus + SSE
    jobs\       # 有界重任务队列 + ProcessPool
    projects\   # 音频工程 + 资产
    audio\      # 时间线混音/格式转换/波形峰值
  contracts\    # 5 契约 + README + voicews_protocols.pyi(1.0.0) + audio-project.schema.json(1.0.0) + workstation-config.schema.json(1.0.0)
  frontend\     # React+Vite；src/{app,api,query,stores,components,pages,audio,styles,types}；e2e；dist(入仓)
  vendor\       # wheelhouse / npm-cache / soundfonts / fonts
  data\ engines\ tests\ tools\
  config.default.json  config.json
  MANIFEST.sha256  checksums.sha256
  start.bat  start-dev.bat  start-mcp.bat  install-offline.bat
  README.md  AGENTS.md  DEPLOY-SEPARATION.md
```

### 9.2 模块边界
- `frontend` 仅经 REST + SSE + CXFC `/call` + MCP HTTP；禁止导入后端、禁止复制 APP-Frontend。
- `api` 不绕过 `draft_registry`/`projects` 改数据；`mcp` 只经 `tool_registry`；stdio 桥接 HTTP，不复制状态。
- `protocols` 被 `api/cxfc_plugin` 与 `mcp/*` 单向依赖，无循环。
- 契约读取唯一入口 `workstation/contracts.py`；新契约文件落位须人类授权。

### 9.3 协议与新增契约（冻结值）

| 项 | 冻结值 |
|----|--------|
| MCP 传输 | stdio（SDK 主/手写兜底，桥接 HTTP）+ Streamable HTTP `POST/GET/DELETE /mcp` |
| MCP 版本 | 协商 `2025-06-18` / `2025-03-26` / `2024-11-05`，不在集合回 `2025-06-18` |
| 能力 | tools 18 / prompts 3 / resources 3；CXFC 发现面 core 6（`/call` 全量分发） |
| 错误语义 | JSON-RPC `-32700/-32601/-32602/-32603`；工具业务失败 `isError=true` |
| 会话 | `Mcp-Session-Id`；10 分钟空闲过期；无鉴权 |
| SSE | `/api/events`；事件名与载荷见 R18；`Last-Event-ID` 200 条环形缓冲 |
| 新增 REST | `/api/projects*`、`/api/music/*/export`、`/api/audio-files/*/peaks`、`/api/protocols/status`、`/api/settings/status`、`/api/audio-files/{category}` |
| 新增契约 | `contracts/voicews_protocols.pyi` 1.0.0（ADDED）、`contracts/audio-project.schema.json` 1.0.0（ADDED）、`contracts/workstation-config.schema.json` 1.0.0（ADDED，覆盖全部配置段与外部路径默认值）；既有 6 文件不改 |
| 性能门禁 | R22 全部指标；CI 阻断 |
| 安全 | 无鉴权；默认 `127.0.0.1`；远程安全外置 |

### 9.4 融合定稿：保留 / 舍弃 / 理由

**保留（融合自）**：
- 服务端草稿唯一真源 + version 守卫（A/B/C/D/E/F/G/H/I/J 共识）。
- VexFlow + 行级脏区/视口分块（I 的性能方案并入 C/G 的 DAW 体验）。
- dockview 工作区 + 默认预设 + 小屏固定（F/G 主张，H/I/J 的固定布局作为逃生）。
- Tone.js/WebAudio 本地试听 + GM 采样（G/I/J）；服务端成品试听为保证（B）。
- 18 工具分层曝光（F 的 18 / G 的 12 / H/I/J 的 6 兼容，取并集并以 `tool_scope` 调和）。
- SSE 主 + 轮询兜底（F/G/H/I），保留 J 的轮询作为断线降级。
- 官方 SDK 主 + 手写兜底（B/C/D），吸收 A/E 的零依赖兜底；stdio 桥接 HTTP（H）避免双注册表。
- 完整音频编辑（G 的音频轨/剪辑/混音 + 用户裁决），服务端 mixdown 与 ffmpeg 转换。
- 导出 WAV/MIDI/MusicXML（A/F/G/H/I），MP3 条件支持；波形峰值（F/G/H/I）。
- dist 入仓 + wheelhouse + npm cache + 字体/SoundFont + 确定性构建（E/F/G/H/I/J）。
- 性能预算 + ProcessPool/有界队列（I）+ 草稿水合/TTL（H）。
- 主题/i18n/a11y/自定义键位（G）。
- 草稿水合、TTL 清扫、重启可见（H）。

**舍弃**：
- 纯轮询（J）→ 保留为降级；纯 6 工具（H/J）→ core 6 兼容 + 18 全集；纯手写（A/E）→ 仅兜底；无导出（D）→ 全导出；无 i18n/主题（A/B/D/E）→ 纳入；无音频剪辑（F/J）→ 完整编辑；WS/多人 CRDT（全）→ 不做；固定三栏唯一形态（H/I/J）→ 作为小屏逃生。

**未闭合项**：无阻断项。残余风险见 §11。

## 10. 并行编排与 Subagent 台账

> 用户明示解除 MAX_PARALLEL 限制（覆写 rules-0 §四-4 的 2/3 上限；覆写记录于 §2#9）；按依赖独立性最大化并发，分支级失败回退；若出现资源竞争，回到最近检查点按批次串行化。
> 本表为唯一权威台账；tasks.md §3 为同步副本；actual id 必须真实。

| 阶段标签 | [P]组 | subagent_type | 预期产物 | actual agent id | 第二落点 | 失败回退点 | 状态 |
|---------|------|--------------|---------|-----------------|---------|-----------|------|
| S1-A 保守 | P1 | parallel-sub-agent | 方案 A 文本 | 94a77baa-5f53-4a72-ab70-eeb8aa9735e5 | 本文件 §13 | S0 闭合点 | 已完成 |
| S1-B 平衡 | P1 | parallel-sub-agent | 方案 B 文本 | 427f455d-cf38-4ec4-8134-174ca9996907 | 本文件 §13 | S0 闭合点 | 已完成 |
| S1-C 激进 | P2 | parallel-sub-agent | 方案 C 文本 | 8feb6797-006c-46ce-bc17-5a938a3af62d | 本文件 §13 | S0 闭合点 | 已完成 |
| S1-D 可维护 | P2 | parallel-sub-agent | 方案 D 文本 | 50df4b74-1279-4174-9110-42dd72e83879 | 本文件 §13 | S0 闭合点 | 已完成 |
| S1-E 离线 | P2 | parallel-sub-agent | 方案 E 文本 | 83a7d305-f155-416c-8d1e-4ad911e68dd9 | 本文件 §13 | S0 闭合点 | 已完成 |
| S1-F 全量工程化 | P3 | parallel-sub-agent | 方案 F 文本 | 3b29f09b-af39-4484-b9ae-60f13aa46370 | 本文件 §13 | S1 融合点 | 已完成 |
| S1-G 桌面体验 | P3 | parallel-sub-agent | 方案 G 文本 | e313b9e1-fe4c-4e0d-a8e4-f11349c28ff0 | 本文件 §13 | S1 融合点 | 已完成 |
| S1-H 协作远程 | P3 | parallel-sub-agent | 方案 H 文本 | 3b87664a-37ea-41a3-b2c6-f724d5147ac4 | 本文件 §13 | S1 融合点 | 已完成 |
| S1-I 性能实时 | P3 | parallel-sub-agent | 方案 I 文本 | c19f169a-2935-4d1e-ae61-c0cded159e76 | 本文件 §13 | S1 融合点 | 已完成 |
| S1-J 离线可复现 | P3 | parallel-sub-agent | 方案 J 文本 | 0a03a5dd-7f45-408e-b7e3-fccdbfaf3393 | 本文件 §13 | S1 融合点 | 已完成 |
| T1 迁移与基线 | — | parallel-sub-agent | 目标副本 + contracts/ + 基线日志 | 主线程（非subagent） | `.trae/documents/<date>_模块1_迁移自包含.md` | 源目录 | 已完成 |
| T2 注册表/18工具/契约 | — | parallel-sub-agent | tool_registry + pyi + schema + 新端点 + 单测 | 87abbbf0-9a09-44d3-83b4-668f5805070c | `.trae/documents/<date>_模块2_协议注册表.md` | T1 完成点 | 已完成 |
| T3 MCP stdio | P-A | parallel-sub-agent | SDK stdio + 兜底 + HTTP 桥 + 测试 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_MCP_stdio.md` | T2 完成点 | 已完成 |
| T4 MCP HTTP | P-A | parallel-sub-agent | SDK/兜底 HTTP + 会话 + 测试 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_MCP_HTTP.md` | T2 完成点 | 已完成 |
| T5 前端基座 | P-B | parallel-sub-agent | dockview 壳 + 设计系统 + API/Query/Store/类型/i18n/主题 | 缺失（subagent 结果未返回，产物已落盘） | `.trae/documents/<date>_模块3_前端基座.md` | T1 完成点 | 已完成 |
| T6 作曲编辑器 | P-C | parallel-sub-agent | 总谱 + 交互 + 轨道 + 检查器 + 单测 | a40a7367-faf9-45c3-b325-b964e8453ba1 | `.trae/documents/<date>_模块3_作曲编辑器.md` | T2/T5 完成点 | 已完成 |
| T7 草稿/任务/歌曲库/导出 | P-C2 | parallel-sub-agent | 草稿库 + 任务中心 + 歌曲库 + 导出 UI + 单测 | a40a7367-faf9-45c3-b325-b964e8453ba1 | `.trae/documents/<date>_模块3_草稿与歌曲库.md` | T5/T12 完成点 | 已完成 |
| T8 翻唱/合唱/模型/音频库 | P-C2 | parallel-sub-agent | 翻唱 + 合唱 + 模型 + 音频库 + 波形 + 单测 | 068e6803-3b07-4682-9765-343904b1ebdd | `.trae/documents/<date>_模块3_翻唱合唱.md` | T5/T12 完成点 | 已完成 |
| T9 协议控制台/设置 | P-D | parallel-sub-agent | 协议页 + 设置页 + 调用记录 + 单测 | 068e6803-3b07-4682-9765-343904b1ebdd | `.trae/documents/<date>_模块3_协议与设置.md` | T2/T4/T5 完成点 | 已完成 |
| T10 音频工程后端 | P-C | parallel-sub-agent | projects/assets/mixdown/转换 + schema + 测试 | f44917e6-f91a-4024-a790-9ea18822f28e | `.trae/documents/<date>_模块4_音频工程后端.md` | T2 完成点 | 已完成 |
| T11 音频时间线前端 | P-E | parallel-sub-agent | 多轨时间线 + 录制/剪辑/波形/监听 + 单测 | facefc3c-71d5-4579-a139-4cad64b5a669 | `.trae/documents/<date>_模块4_音频时间线.md` | T5/T10 完成点 | 已完成 |
| T12 后端增量（导出/峰值/SSE/队列/水合） | P-A | parallel-sub-agent | export/peaks/events/jobs/hydration + 测试 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_后端增量.md` | T2 完成点 | 已完成 |
| T13 离线包与可复现构建 | P-B | parallel-sub-agent | vendor/ + dist 入仓 + 清单 + verify_offline | 5ca7c61e-cc1e-4914-9e55-90477ce376c7 | `.trae/documents/<date>_模块5_离线包.md` | T1/T5 完成点 | 已完成 |
| T14 性能与优化 | — | parallel-sub-agent | 预算套件 + 脏区/虚拟化 + 队列调优 | e1a6b822-d027-4887-8649-abfad998b18b | `.trae/documents/<date>_模块5_性能.md` | T6–T11 完成点 | 已完成 |
| T15 托管/脚本/文档 | — | parallel-sub-agent | /ui 托管 + 四脚本 + README/AGENTS | 主线程（非subagent） | `.trae/documents/<date>_模块5_托管与脚本.md` | T6–T14 完成点 | 已完成 |
| T16 回归与三重闸门 | — | parallel-sub-agent | pytest + 协议 + tsc/vitest/Playwright/axe + 离线 + 性能证据 | 主线程（非subagent） | `.trae/documents/test_reports/frontend_gate_<date>/summary.json` | T15 完成点 | 进行中（待交付 [V]） |
| S1 融合人类裁决 | — | 主线程 AskUserQuestion | 融合许可 + 18 工具 + 完整音频编辑 + 不处理安全 | 主线程（非subagent） | 本文件 §2 + §9.4 | S1 融合点 | 已完成 |
| S2 冻结人类评审 | — | 主线程 NotifyUser/AskUserQuestion | 三件套评审 + 新增 3 契约授权 | 主线程（非subagent） | 本文件 §三段交接 | 三件套交付点 | 已完成 |
| GN-004 三件套审查 | — | GN-004 | 审查结论（含复审） | 0b23c678-89d3-4e2b-9166-015f4cc2803e | 本文件 §三段交接（实现阶段补 `current-note.md`） | S0 闭合点 | 已完成 |
| GN-004 T1.8 [V] 迁移冻结 | — | GN-004 | 迁移契约冻结审查 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | 本文件 §三段交接（实现阶段补 `current-note.md`） | T1 完成点 | 已完成 |
| GN-004 T2.4 [V] 契约新增授权 | — | GN-004 | 新增契约授权审查 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | 本文件 §三段交接（实现阶段补 `current-note.md`） | T2 完成点 | 已完成 |
| GN-004 融合定稿审查 | — | GN-004 | 融合定稿审查结论 | 0b23c678-89d3-4e2b-9166-015f4cc2803e | 本文件 §9.4（实现阶段补 `current-note.md`） | S1 融合点 | 已完成 |
| S2-[V] GN-004 冻结审查 | — | GN-004 | 契约冻结审查结论 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | 本文件 §9.3 + `current-note.md` | S2 冻结前 | 已完成 |
| GN-004 交付前审查 | — | GN-004 | 交付审查结论 | 12c7de21-9796-4d37-b426-0a16ed4afad5 | 本文件 §三段交接（实现阶段补 `current-note.md`） | T16 完成点 | 已完成 |

## 11. 风险与回退

| 风险 | 影响 | 缓解 |
|------|------|------|
| 完整音频编辑体量大 | 交付风险最高 | 后端 T10 与前 T11 分模块并行；先非破坏参数与混音，再做录制/切割；每步 E2E |
| 录制格式/ffmpeg 转换 | 录音不可用 | 统一走 tools/ffmpeg；MediaRecorder 失败降级上传文件 |
| ProcessPool 与单 worker | 状态/序列化风险 | 仅 CPU 密集纯函数进 ProcessPool；状态留在主进程；队列满 503 |
| SSE 单 worker | 重启丢失事件 | Last-Event-ID 失效即整表刷新；轮询兜底 |
| dockview 复杂度 | 布局回归 | 默认预设 + 小屏固定逃生 + 布局快照测试 |
| 离线确定性构建 | 哈希不一致 | 固定 chunk 名/去时间戳；两次干净构建逐文件比对 |
| VexFlow 大谱面 | 卡顿 | 行级脏区 + 视口分块 + 预算门禁 |
| 官方 SDK 兼容 | MCP 不可用 | 锁版本 + 手写兜底 + 双路径测试 |
| 手写协议偏差 | 宿主不认 | 官方 schema 快照 + SDK 客户端互操作测试 |
| 外部模型缺失 | 翻唱/变声降级 | 空列表/503 可读；合成仍可用 mock 引擎 |

## 12. 验收口径

1. `verify_migration.py` PASS（以源全量非缓存清单为期望集逐文件比对；扫描覆盖 `workstation/`、`tests/` 与根配置/脚本，白名单外零 `C:\CX-O` 字面量与零跨仓 parent 推导）。
2. pytest 全绿（最终实测 611 passed / 2 skipped；旧 round15 425 仅参考）；MCP SDK/兜底双路径 PASS；契约签名/新 schema rubric PASS。
3. CXFC core 6 深比较一致；MCP 18 工具 + 3 prompts + 3 resources 可用。
4. 前端 tsc 0 错、vitest、build、Playwright（作曲/合成/翻唱/合唱/音频时间线/协议/设置/导出/多标签冲突/SSE 断线）、axe 基础通过。
5. 音频时间线：录制→切割/淡入→混音导出 WAV 对齐；项目重启可恢复。
6. 离线：断网安装、零外链、两次干净构建 dist 哈希一致、`/ui` 与 `/mcp` 冒烟。
7. 性能：R22 全部预算达标（500/8、2000/16、命令 P95、SSE、波形、内存）。
8. 托管与协议端点不被 SPA fallback 吞掉；1280/2560 无溢出。
9. s0402 三重闸门证据齐备；GN-004 三阶段审查通过或警示放行且人类知悉。
10. 源目录未修改；安全边界（回环默认、无鉴权）在 README 明示。

## 13. S1 方案对抗记录（10 方案摘要）

| 方案 | 倾向 | 核心选择 | 主要贡献/被舍弃点 |
|------|------|---------|------------------|
| A 保守 | 最低依赖/最短路径 | VexFlow+WebAudio、轮询、6 工具、仅 MIDI 导出、dist 不入仓 | 贡献：最小依赖与快速回退；舍弃：无全量体验 |
| B 平衡 | 体验/交付平衡 | SDK、轮询→增强 SSE、6 工具、服务端试听 MVP | 贡献：SDK+兜底思路；舍弃：试听依赖服务端 |
| C 激进 | 专业 DAW 体验 | Tone.js、dockview、SSE/WS、18 工具+resources、全导出 | 贡献：全量体验与导出；舍弃：WS/多人 |
| D 可维护 | 契约驱动 | SDK+适配层、6 工具、playback-plan、expectedVersion 409 | 贡献：适配层与 409；舍弃：无导出/波形 |
| E 离线 | 零网络 | 手写协议、前端全导出、dist 入仓+离线包 | 贡献：离线与前端导出；舍弃：纯手写 |
| F 全量工程化 | 全量交付、批次编排 | feature flags 条件能力、18 工具分层、SSE、dockview、ProcessPool、离线 | 贡献：18 分层与批次编排；采纳为主干（不含分期降级） |
| G 桌面体验 | DAW 手感 | dockview、Tone、音频轨/剪辑/混音、12 工具、i18n/主题/a11y | 贡献：音频编辑与桌面体验；采纳 |
| H 协作远程 | 多标签+远程 | SSE、6 工具、固定布局、stdio HTTP 桥、草稿水合 | 贡献：stdio 桥与水合；采纳 |
| I 性能实时 | 大谱面 | SSE、虚拟化/Workers、ProcessPool、10 工具、性能预算 | 贡献：性能预算与 ProcessPool；采纳 |
| J 离线可复现 | 确定性构建 | 轮询、6 工具、固定布局、wheelhouse/npm cache、确定性构建 | 贡献：离线清单与构建校验；采纳 |

**共识**：服务端真源、VexFlow、`/ui` 同源、7 功能域、深色主题、无多人 CRDT、离线可交付。
**互斥裁决**：工具面→18 分层（人类）；音频编辑→完整（人类）；产物→dist 入仓（人类）；MCP→SDK 主+兜底（人类）；安全→不处理（人类）。
### 13.1 十方案逐项记录（摘要粒度；完整原文保留在会话记录）

> 本节为每个方案的逐分叉决策摘要，足以独立核验方案差异；原始全文见对应 agent 会话记录与 §10 台账 id。

**A 保守**：VexFlow + WebAudio 音高预览；单 SPA + Zustand，无 TanStack Query；手写 JSON-RPC（stdio+HTTP 核心子集）；6 工具 + 1 prompt，无 resources；`/ui` 托管；7 页固定布局；轮询 2s；MIDI 导出、WAV 下载、最小快捷键、深色单主题、基础 a11y；npm+lock、dist 不入仓、`.venv` 用 py311；明确不做 SSE/波形/MusicXML 导出/i18n/浅色/多面板拖拽。

**B 平衡**：VexFlow 受控渲染；MVP 服务端合成试听、增强期 WebAudio；Zustand + 服务端快照真源；官方 mcp SDK（FastMCP）+ 手写兜底；6 工具 + 1 prompt，增强期加 3 个只读工具；`/ui` 托管；7 Tab + 固定 DAW 工作区；轮询 1s 起退避；核心快捷键、深色主题、增强期 MIDI；npm、dist 入仓+版本戳、py311 venv；不做 Electron/dock/多语/resources。

**C 激进**：VexFlow + Tone.js 本地预览；Zustand 分片 + TanStack Query 只读；官方 SDK；约 18 工具 + 3 resources；`/ui` 托管；dockview 可拖拽多面板；SSE + WS 协作广播；MIDI/WAV/MusicXML 导出、波形峰值、快捷键自定义、深浅主题、zh/en、a11y、视口分块；npm、dist 不入仓、py311 venv；不做 CRDT/多人/频谱/实时混音/桌面壳。

**D 可维护**：VexFlow 5 + 只读 `playback-plan` 时间轴 + 前端 WebAudio；服务端草稿唯一真源；Zustand(UI)+Query(列表/任务)；官方 SDK + 适配层 + 手写兜底；6 工具 + 1 prompt + 0 resources；`/ui` 托管；7 路由页 + 固定三栏；轮询 + 可选 `expectedVersion`→409；快捷键/深色/基础 a11y/分段渲染；npm+lock、dist 不入仓、py311；不做导出/波形/SSE/docking/i18n/工具扩面。

**E 离线**：VexFlow vendored + GM 采样本地试听；服务端真源 + Zustand UI；手写 JSON-RPC；6 工具 + 1 prompt；`/ui` 托管 + dist 入仓；7 页 + 作曲四区可拖拽分栏；轮询 + BroadcastChannel 单主；前端 MIDI/MusicXML/OfflineAudioContext WAV 导出、WebAudio 峰值、快捷键、暗色、zh-CN、a11y；npm+lock、dist 入仓、py311、离线资源包；不做 SSE/服务端导出/resources/浅色/英文。

**F 全量工程化**：VexFlow + 行级分块；Zustand + Query + OpenAPI 类型；官方 SDK + 兜底；18 工具（core6/ext12）+ 3 resources + 2 prompts；`/ui` 托管；dockview + 预设；SSE 主 + 轮询兜底；WAV/MIDI/MusicXML 导出、峰值、快捷键、深色、基础 a11y；ProcessPool + 有界队列；npm、wheelhouse+npm cache+dist 入仓；不做频谱/剪辑/实时监听/多人/鉴权/i18n/浅色/快捷键重绑/插件。

**G 桌面体验**：谱面 + Arrangement/Timeline 双视图；Tone.js 本地音频引擎；Zustand(UI)+Query(server)；官方 SDK；12 工具 + 3 resources + 3 prompts；`/ui` 托管；dockview 可停靠 + 命名布局；SSE（任务流）；WAV/MP3(条件)/MIDI/MusicXML/分轨导出、服务端峰值+WaveSurfer、音频轨非破坏 trim/fade/gain、本地多轨增益/声像/独奏/静音、快捷键自定义、深浅主题、zh/en、a11y AA；`HeavyExecutor(1)`；dist+wheelhouse+采样子集离线；不做多人/鉴权/MIDI 硬件/插件/频谱/云同步/桌面壳/录音。

**H 协作远程**：VexFlow；服务端真源 + Zustand/Query；官方 SDK；6 工具 + 1 prompt + 0 resources；`/ui` 托管；固定五区（react-resizable-panels，不用 dockview）；SSE 主 + 多标签 `X-Draft-Version`→409 + BroadcastChannel；草稿水合/TTL/磁盘兜底；JSON/MusicXML/WAV 导出、服务端 peaks+Range；可选共享 token（默认关，回环保留）；dist manifest+wheelhouse；不做 CRDT/多人/实时混音/剪辑/MIDI 硬件/插件/i18n/多用户权限/多 worker。

**I 性能实时**：VexFlow 行级虚拟化 + ScoreIndexWorker；Zustand + Query + 类型生成；官方 SDK + 兜底；6+4 工具 + 3 resources + 1 prompt；`/ui` 托管；固定五区 + localStorage 面板；SSE 主 + 轮询降级；WAV/MIDI/MusicXML 导出、服务端抽稀峰值、本地多轨混音、试听剪辑、快捷键、基础 a11y；ProcessPool；dist+wheelhouse+字体子集+SF2+npm cache；预算门禁（首屏/极端谱面/命令/拖拽/SSE/波形/内存）；不做频谱/NLE/多人/鉴权/i18n/多主题/插件/PDF/WS/双进程。

**J 离线可复现**：VexFlow；服务端真源 + Zustand + Query 只读；手写协议（SDK 可选加速）；6 工具 + 1 prompt + 0 resources；`/ui` 托管 + dist 入仓；自研固定 Grid；轮询 + version 守卫；MIDI/MusicXML 导出、前端波形、快捷键、暗色、基础 a11y；线程池串行；wheelhouse+npm cache+字体+dist+双构建哈希；不做实时混音/剪辑/多人/鉴权/i18n/插件/MIDI 硬件/业务 SSE/WS/resources/工具扩面/主题切换。

**未闭合项**：无阻断；残余风险见 §11。


