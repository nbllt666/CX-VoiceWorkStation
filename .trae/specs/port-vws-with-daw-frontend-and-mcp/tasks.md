# Tasks — CX-VoiceWorkStation 独立迁移 + 专业 DAW 前端 + MCP/CXFC 双协议

> change-id: `port-vws-with-daw-frontend-and-mcp`
> 执行原则：用户明示解除 `MAX_PARALLEL_PER_BATCH` 限制，按依赖独立性最大化并发；分支失败仅回退该分支。
> 闭合判据：产物存在 + 测试/命令 PASS + 证据落盘。

## 1. 任务清单

- [x] Task 1: 迁移源项目并完成自包含基线
  - [x] 1.1 复制 `workstation/`、`tests/`、`data/`、`engines/`、`tools/`、`start.bat`、`requirements.txt`、`pyproject.toml`、`AGENTS.md`、`DEPLOY-SEPARATION.md` 与历史日志；排除 `.mypy_cache/`、`.pytest_cache/`、`**/__pycache__/`、`engines/**/.git/`
  - [x] 1.2 复制 5 契约 + README 到 `contracts/`，逐文件 MD5 与源一致
  - [x] 1.3 新增 `workstation/contracts.py` 单点路径解析，替换 `cxfc_plugin.py`、`draft_registry.py`、`inventory.py`、`tests/test_score.py`、`tests/test_inventory.py` 共 5 处 CX-O 根推导
  - [x] 1.4 `config.default.json` 承载外部默认值；`config.py` 三层合并（default + config.json + env），零 `C:\CX-O` 字面量、零跨仓 parent 推导（`_BASE_DIR.parent / "CXO-ModelStation"` 等全部改为配置默认值）；新增 `mcp/protocols/events/projects/audio_edit` 段（MP3 可用性仅由 ffmpeg 探测）；同步 `tests/test_config.py` 与 `test_config_contract.py`
  - [x] 1.5 `start.bat` 解释器链 `.venv` → `C:\CX-O\py311` → 全局 python，固定 `--workers 1`；`.venv` 由 `C:\CX-O\py311`（3.13）创建并安装 requirements（wheelhouse 与 venv 同为 cp313）
  - [x] 1.6 `tools/verify_migration.py`：以源全量非缓存清单为期望集逐文件比对（含 MD5）；断链扫描覆盖 `workstation/`、`tests/` 与根配置/脚本（白名单 config.default.json/config.json/start.bat）；白名单外零 `C:\CX-O` 字面量与零跨仓 parent 推导；豁免项须人类授权
  - [x] 1.7 基线 pytest；证据 `.trae/documents/test_reports/migration_baseline_<date>.log`
  - [x] 1.8 [V] 迁移契约冻结确认（**主线程**拉起 GN-004 + AskUserQuestion；subagent 不得自行闭环）
  - **闭合**：verify_migration 退出码 0；pytest 全绿；源目录清单/MD5 不变；[V] 已裁决。

- [x] Task 2: 共享注册表、18 工具、新契约与基础端点
  - [x] 2.1 `workstation/protocols/tool_registry.py`：core 6 + 扩展 12（`music_get_draft`、`music_list_drafts`、`music_delete_draft`、`music_import_musicxml`、`music_export`、`music_list_audio_files`、`music_waveform`、`cover`、`svc`、`project_edit`、`project_mixdown`、`music_upload_audio`）；3 prompts（virtual-singer-compose / compose-from-lyrics / arrangement-suggestions）；3 resources（score schema / draft / audio）；`exposed_in` 分层
  - [x] 2.2 `api/cxfc_plugin.py` 改为消费注册表；`GET /tools` 按 `cxfc.tool_scope` 过滤（默认 core 6，深比较一致）；`POST /call` 始终按全量注册表分发（MCP stdio 桥接依赖）
  - [x] 2.3 `services/cxfc_registration.py` 复用注册表载荷
  - [x] 2.4 [V] 新增 `contracts/voicews_protocols.pyi` 1.0.0、`contracts/audio-project.schema.json` 1.0.0、`contracts/workstation-config.schema.json` 1.0.0（**主线程 GN-004 + AskUserQuestion 双闸门授权**；既有 6 文件不改）
  - [x] 2.5 `api/protocol_status.py`（`GET /api/protocols/status`）、`GET /api/settings/status`、`GET /api/audio-files/{category}` 列表
  - [x] 2.6 测试：`test_tool_registry.py`、`test_protocol_contract.py`（签名/工具集合）、`test_config_contract.py`（config.default.json 全键合法、默认值覆盖、env 覆盖）、新端点测试、CXFC 快照深比较
  - **闭合**：core 6 一致；18 工具可用；3 prompts/3 resources 可列可读；签名 rubric PASS；三端点 PASS。

- [x] Task 3: MCP stdio（[P-A]，依赖 T2）
  - [x] 3.1 官方 `mcp` SDK 接入：`initialize/tools/list/tools/call/prompts/list/prompts/get/resources/list/resources/read/ping`；版本协商
  - [x] 3.2 `stdio_server.py`：SDK 主；SDK 不可用切手写 JSON-RPC 兜底；**业务调用桥接本机 `POST /call`（全量分发，可达 18 工具）**；健康检查 + 可读错误 + 可选自动拉起后端
  - [x] 3.3 测试：SDK 路径、兜底路径、stdout 纯净、非法 JSON/未知方法/参数非法、后端未启动
  - **闭合**：双路径集成测试 PASS；stdout 无非协议输出。

- [x] Task 4: MCP HTTP（[P-A]，依赖 T2）
  - [x] 4.1 `http_router.py`：SDK 主/手写兜底挂载 `POST/GET/DELETE /mcp`；`Mcp-Session-Id`；SSE；10 分钟过期
  - [x] 4.2 `main.py` 挂载；CORS 增加 5173；SPA fallback 排除 `/mcp`
  - [x] 4.3 测试：会话全流程、未知会话 404、SSE 建立/关闭、兜底切换
  - **闭合**：HTTP 双路径测试 PASS；不影响既有端点。

- [x] Task 5: 前端基座（[P-B]，依赖 T1）
  - [x] 5.1 `frontend/`：React18+TS+Vite6+Tailwind+Zustand+TanStack Query+VexFlow+Tone+WaveSurfer+dockview+lucide；vitest+RTL+Playwright+axe
  - [x] 5.2 dockview 壳 + 默认预设 + 小屏固定逃生 + 布局持久化（schema 版本）
  - [x] 5.3 设计系统：深/浅主题 token、排版、按钮/输入/滑杆/面板/Toast/空态/加载态
  - [x] 5.4 API 层：`http`（错误/超时）、`music/drafts/songs/cover/duet/svc/audio/projects/exports/protocols/settings/cxfc/mcp/events`；`openapi-typescript` 生成 DTO + CI diff
  - [x] 5.5 Zustand（UI/selection/transport/audio）+ TanStack Query（服务端缓存/失效）+ SSE 客户端（轮询兜底）
  - [x] 5.6 i18n（zh-CN/en-US）、快捷键注册表 + 自定义键位、命令面板、基础 a11y
  - [x] 5.7 `VITE_MOCK=1` Mock 层；基座单测
  - **闭合**：typecheck 0、vitest 全绿、build 成功；7 页路由壳可进。

- [x] Task 6: 作曲编辑器（[P-C]，依赖 T5）
  - [x] 6.1 VexFlow 总谱：主旋律置顶 + 歌词 + 和弦 + 伴奏轨堆叠；行级脏区 + 视口分块
  - [x] 6.2 交互：点击添加、选中修改、拖拽、行内歌词；撤销/重做
  - [x] 6.3 轨道面板：增删、GM 128 分组、打击乐、auto/manual、节奏型、音量/声像防抖、编排、独奏/静音
  - [x] 6.4 检查器 + 走带（播放/停止/循环/拍位跳转）
  - [x] 6.5 命令分发：version 守卫、10 错误码文案、409 冲突提示
  - [x] 6.6 单测（交互→命令、version 丢弃、轨道操作）
  - **闭合**：新建草稿→加音符→加轨→编排→undo/redo 全链路可用。

- [x] Task 7: 草稿、任务、歌曲库与导出（[P-C2]，依赖 T5/T12）
  - [x] 7.1 草稿库：列表/新建/载入/删除；MusicXML 导入
  - [x] 7.2 校验面板与合成对话框（SVC/transpose/增益）
  - [x] 7.3 任务中心：SSE 主 + 轮询兜底；stage/progress/steps/error；完成播放
  - [x] 7.4 歌曲库：列表/详情/试听/删除（409 文案）
  - [x] 7.5 导出 UI：WAV/MIDI/MusicXML（MP3 条件显示）
  - [x] 7.6 单测
  - **闭合**：草稿→校验→合成→完成→播放→导出全链路。

- [x] Task 8: 翻唱、合唱、模型、音频库（[P-C2]，依赖 T5/T12）
  - [x] 8.1 上传组件（`/api/audio-uploads`）与试听
  - [x] 8.2 翻唱页：音域分析（profile/transpose/range_warning/profile_unavailable/separation_used）、画像列表、SVC 推理播放/下载
  - [x] 8.3 合唱页：参数、提交、轮询、成品播放；503 指引与禁用
  - [x] 8.4 模型页只读列表
  - [x] 8.5 音频库：songs/svc-results/duet/projects 浏览、波形、试听、删除
  - [x] 8.6 单测
  - **闭合**：分离未就绪/模型为空/任务失败三种边界可读。

- [x] Task 9: 协议控制台与设置（[P-D]，依赖 T2/T4/T5）
  - [x] 9.1 消费 `/api/protocols/status` 与 `/api/settings/status`
  - [x] 9.2 CXFC 面板：tools/skills 清单 + 手动调用
  - [x] 9.3 MCP 面板：端点/stdio 命令/版本/工具数 + initialize/tools/list 联调
  - [x] 9.4 调用记录 20 条（localStorage）
  - [x] 9.5 设置页：运行信息、外部路径可达、离线资源状态、安全边界说明
  - [x] 9.6 单测
  - **闭合**：本地调用成功并记录；设置页不可达路径显示指引。

- [x] Task 10: 音频工程后端（[P-C]，依赖 T2）
  - [x] 10.1 `contracts/audio-project.schema.json` 消费；`workstation/projects/`：项目 CRUD、资产、轨道/片段模型
  - [x] 10.2 `api/projects.py`：`GET|POST /api/projects`、`GET|PUT|DELETE /{id}`、`POST /{id}/assets`、`POST /{id}/mixdown`、`GET /{id}/mixdown/{task_id}`
  - [x] 10.3 录制格式转换：webm/opus/m4a → wav（tools/ffmpeg，子进程，超时/失败可读）
  - [x] 10.4 `workstation/audio/timeline_mixer.py`：按 clip start/trim/fade/gain 混音（ffmpeg filter_complex 或 numpy，ProcessPool）
  - [x] 10.5 测试：项目 CRUD、上传、mixdown 时长/对齐、非法参数、防穿越
  - **闭合**：项目保存/重启可恢复；mixdown WAV 时长与参数一致。

- [x] Task 11: 音频时间线前端（[P-E]，依赖 T5/T10）
  - [x] 11.1 多轨时间线：音频轨 + 谱面轨；拖拽对齐、缩放、标尺
  - [x] 11.2 导入/录制（MediaRecorder，失败降级上传）、波形（WaveSurfer）
  - [x] 11.3 剪辑：切割/修剪、淡入淡出、增益、静音/独奏
  - [x] 11.4 本地多轨监听（WebAudio/Tone.js）与电平
  - [x] 11.5 混音导出（调用 `/mixdown`）与任务/播放
  - [x] 11.6 单测 + 交互快照
  - **闭合**：录制→切割/淡入→混音导出全链路可用；参数刷新后保留。

- [x] Task 12: 后端增量：导出、波形、SSE、重任务队列、草稿水合（[P-A]，依赖 T2）
  - [x] 12.1 `api/exports.py`：songs/drafts 导出 WAV/MIDI/MusicXML；MP3 条件支持；导出回读测试
  - [x] 12.2 波形峰值：`GET /api/audio-files/{category}/{name}/peaks`，numpy 降采样 + mtime/size 缓存
  - [x] 12.3 `workstation/events/`：EventBus + `GET /api/events`（SSE，Last-Event-ID，200 环，15s 心跳）
  - [x] 12.4 `workstation/jobs/`：有界队列 + ProcessPool(1)，队列满 503；流水线接入
  - [x] 12.5 草稿水合、TTL 清扫接线、list/get 磁盘兜底
  - [x] 12.6 测试：导出往返、峰值性能、SSE 事件、队列满、重启草稿可见
  - **闭合**：全部测试 PASS；重启后磁盘草稿可见；队列不阻塞事件循环。

- [x] Task 13: 离线包与可复现构建（[P-B]，依赖 T1/T5）
  - [x] 13.1 `vendor/wheelhouse`（cp313-win_amd64）、`vendor/python-3.13`（嵌入式运行时）、`vendor/npm-cache`、`vendor/soundfonts`、`vendor/fonts`
  - [x] 13.2 `frontend/dist` 入仓 + `build-info.json`；`MANIFEST.sha256`/`checksums.sha256`
  - [x] 13.3 确定性构建（固定 chunk 名、去时间戳）；两次干净构建逐文件哈希相等
  - [x] 13.4 `install-offline.bat`、`tools/verify_offline.py`（断网安装、零外链、哈希、`/ui` 与 `/mcp` 冒烟）
  - **闭合**：verify_offline 全 PASS；断网冷启动成功。

- [x] Task 14: 性能预算与优化（—，依赖 T6–T11）
  - [x] 14.1 固定 fixture：500 音符/8 轨、2000 音符/16 轨
  - [x] 14.2 预算套件：首屏/可交互、命令 P95、拖拽 fps、SSE 延迟、波形、内存
  - [x] 14.3 优化：行级脏区、视口分块、Worker/OfflineAudioContext、缓存
  - [x] 14.4 CI 门禁与证据落盘
  - **闭合**：R22 全部指标达标（不允许以“降级说明”替代）；证据落盘并在 CI 阻断。

- [x] Task 15: 托管、脚本与文档（依赖 T6–T14）
  - [x] 15.1 `/ui` 托管（SPA fallback 仅 `/ui/*`）、`/` 302、静态缓存头
  - [x] 15.2 `start.bat`/`start-dev.bat`/`start-mcp.bat`/`install-offline.bat`
  - [x] 15.3 `README.md`：安装/启动/CXFC/MCP/离线/单 worker/安全边界/外部资源/能力矩阵
  - [x] 15.4 `AGENTS.md` 更新迁移边界、协议边界、目录豁免；`.trae/documents/` 变更记录
  - **闭合**：`/ui/` 可访问；协议端点不被吞；脚本可启动。

- [x] Task 16: 全量回归与三重闸门（依赖 T1–T15）
  - [x] 16.1 pytest 全量 + verify_migration + verify_offline
  - [x] 16.2 MCP SDK/兜底双路径 + CXFC core 6 深比较
  - [x] 16.3 前端 tsc/vitest/build/axe
  - [ ] 16.4 Playwright：作曲编辑、合成（mock 引擎 + VITE_MOCK）、翻唱/合唱、音频时间线（录制/切割/混音）、协议、设置、导出、多标签冲突、SSE 断线、`/ui` 托管（当前仅覆盖壳/页面/性能；R19 浏览器录制全链路未闭合）
  - [x] 16.5 性能预算 + 离线冷启动
  - [x] 16.6 s0402 三重闸门证据（四固定文件 + summary.json）
  - [x] 16.7 **主线程**拉起 GN-004 交付前审查 + AskUserQuestion 人类最终裁决（批准交付 / 要求修正 / 暂停）；未闭合项逐项登记
  - **闭合**：全部 PASS；GN-004 通过或警示放行且人类知悉。

## 2. 依赖关系

```text
T1 ──┬──> T2 ──┬──> T3 (P-A)
     │        ├──> T4 (P-A)
     │        ├──> T12 (P-A) ──> T7/T8 (P-C2)
     │        ├──> T10 (P-C) ──> T11 (P-E)
     │        └──> T6 (P-C，需 T2 工具面)
     ├──> T5 (P-B) ──┬──> T6/T7/T8/T11
     │               ├──> T9 (P-D，需 T2+T4+T5)
     │               └──> T13 (P-B，vendor 先行)
     └──> T13 (vendor 部分)

T6–T11 ──> T14
T6–T14 ──> T15 ──> T16
```

- T2 与 T5 可并行（均只依赖 T1）。
- P-A：T3/T4/T12 在 T2 闭合后同批并发。
- P-B：T5 与 T13（vendor 物料先行；dist 打包待 T5 首版构建）。
- P-C：T6/T10 在 T2+T5 就绪后并发。
- P-C2：T7/T8 在 T12 完成后并发；T9 在 T4 完成后与 P-C2 并发（P-D）。
- P-E：T11 在 T10 后端与 T5 完成后独立推进。
- 任一分支失败仅回退该分支；T1/T2/T5 失败阻断下游。

## 3. 执行台账

> **本表为 spec.md §10 的同步副本**；执行时同步回填真实 `actual agent id`；`<date>` 替换为 `YYYYMMDD`。

| 阶段标签 | [P]组 | subagent_type | 预期产物 | actual agent id | 第二落点 | 失败回退点 | 状态 |
|---------|------|--------------|---------|-----------------|---------|-----------|------|
| S1-A 保守 | P1 | parallel-sub-agent | 方案 A 文本 | 94a77baa-5f53-4a72-ab70-eeb8aa9735e5 | spec.md §13 | S0 闭合点 | 已完成 |
| S1-B 平衡 | P1 | parallel-sub-agent | 方案 B 文本 | 427f455d-cf38-4ec4-8134-174ca9996907 | spec.md §13 | S0 闭合点 | 已完成 |
| S1-C 激进 | P2 | parallel-sub-agent | 方案 C 文本 | 8feb6797-006c-46ce-bc17-5a938a3af62d | spec.md §13 | S0 闭合点 | 已完成 |
| S1-D 可维护 | P2 | parallel-sub-agent | 方案 D 文本 | 50df4b74-1279-4174-9110-42dd72e83879 | spec.md §13 | S0 闭合点 | 已完成 |
| S1-E 离线 | P2 | parallel-sub-agent | 方案 E 文本 | 83a7d305-f155-416c-8d1e-4ad911e68dd9 | spec.md §13 | S0 闭合点 | 已完成 |
| S1-F 全量工程化 | P3 | parallel-sub-agent | 方案 F 文本 | 3b29f09b-af39-4484-b9ae-60f13aa46370 | spec.md §13 | S1 融合点 | 已完成 |
| S1-G 桌面体验 | P3 | parallel-sub-agent | 方案 G 文本 | e313b9e1-fe4c-4e0d-a8e4-f11349c28ff0 | spec.md §13 | S1 融合点 | 已完成 |
| S1-H 协作远程 | P3 | parallel-sub-agent | 方案 H 文本 | 3b87664a-37ea-41a3-b2c6-f724d5147ac4 | spec.md §13 | S1 融合点 | 已完成 |
| S1-I 性能实时 | P3 | parallel-sub-agent | 方案 I 文本 | c19f169a-2935-4d1e-ae61-c0cded159e76 | spec.md §13 | S1 融合点 | 已完成 |
| S1-J 离线可复现 | P3 | parallel-sub-agent | 方案 J 文本 | 0a03a5dd-7f45-408e-b7e3-fccdbfaf3393 | spec.md §13 | S1 融合点 | 已完成 |
| T1 迁移 | — | parallel-sub-agent | 目标副本 + contracts + 基线 | 主线程（非subagent） | `.trae/documents/<date>_模块1_迁移自包含.md` | 源目录 | 已完成 |
| T2 注册表/工具面 | — | parallel-sub-agent | 18 工具 + 新契约 + 端点 + 测试 | 87abbbf0-9a09-44d3-83b4-668f5805070c | `.trae/documents/<date>_模块2_协议注册表.md` | T1 | 已完成 |
| T3 MCP stdio | P-A | parallel-sub-agent | SDK/兜底 + HTTP 桥 + 测试 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_MCP_stdio.md` | T2 | 已完成 |
| T4 MCP HTTP | P-A | parallel-sub-agent | HTTP 会话 + 测试 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_MCP_HTTP.md` | T2 | 已完成 |
| T5 前端基座 | P-B | parallel-sub-agent | 壳/设计/API/Store/类型/i18n/主题 | 缺失（subagent 结果未返回，产物已落盘） | `.trae/documents/<date>_模块3_前端基座.md` | T1 | 已完成 |
| T6 作曲编辑器 | P-C | parallel-sub-agent | 总谱/交互/轨道/检查器/单测 | a40a7367-faf9-45c3-b325-b964e8453ba1 | `.trae/documents/<date>_模块3_作曲编辑器.md` | T2/T5 | 已完成 |
| T7 草稿/任务/库/导出 | P-C2 | parallel-sub-agent | 草稿库/任务中心/歌曲库/导出 | a40a7367-faf9-45c3-b325-b964e8453ba1 | `.trae/documents/<date>_模块3_草稿与歌曲库.md` | T5/T12 | 已完成 |
| T8 翻唱/合唱/模型/音频库 | P-C2 | parallel-sub-agent | 翻唱/合唱/模型/音频库/波形 | 068e6803-3b07-4682-9765-343904b1ebdd | `.trae/documents/<date>_模块3_翻唱合唱.md` | T5/T12 | 已完成 |
| T9 协议控制台/设置 | P-D | parallel-sub-agent | 协议页/设置页/记录 | 068e6803-3b07-4682-9765-343904b1ebdd | `.trae/documents/<date>_模块3_协议与设置.md` | T2/T4/T5 | 已完成 |
| T10 音频工程后端 | P-C | parallel-sub-agent | projects/assets/mixdown/schema | f44917e6-f91a-4024-a790-9ea18822f28e | `.trae/documents/<date>_模块4_音频工程后端.md` | T2 | 已完成 |
| T11 音频时间线前端 | P-E | parallel-sub-agent | 多轨/录制/剪辑/波形/监听 | facefc3c-71d5-4579-a139-4cad64b5a669 | `.trae/documents/<date>_模块4_音频时间线.md` | T5/T10 | 已完成 |
| T12 后端增量 | P-A | parallel-sub-agent | 导出/峰值/SSE/队列/水合 | b70d6ffd-fad5-4914-afe3-ed2dedc04ed6 | `.trae/documents/<date>_模块2_后端增量.md` | T2 | 已完成 |
| T13 离线包 | P-B | parallel-sub-agent | vendor/dist/清单/验证 | 5ca7c61e-cc1e-4914-9e55-90477ce376c7 | `.trae/documents/<date>_模块5_离线包.md` | T1/T5 | 已完成 |
| T14 性能 | — | parallel-sub-agent | fixture/预算/优化/证据 | e1a6b822-d027-4887-8649-abfad998b18b | `.trae/documents/<date>_模块5_性能.md` | T6–T11 | 已完成 |
| T15 托管/脚本/文档 | — | parallel-sub-agent | /ui 托管 + 四脚本 + README/AGENTS | 主线程（非subagent） | `.trae/documents/<date>_模块5_托管与脚本.md` | T6–T14 | 已完成 |
| T16 回归/闸门 | — | parallel-sub-agent | 全量测试 + 三重闸门证据 | 主线程（非subagent） | `.trae/documents/test_reports/frontend_gate_20261101_final/summary.json` | T15 | 已完成 |
| S2 冻结人类评审 | — | 主线程 NotifyUser/AskUserQuestion | 三件套评审 + 新增 3 契约授权 | 主线程（非subagent） | spec.md §三段交接 | 三件套交付点 | 已完成 |
| S1 融合人类裁决 | — | 主线程 AskUserQuestion | 融合许可 + 18 工具 + 完整音频编辑 + 不处理安全 | 主线程（非subagent） | spec.md §2 + §9.4 | S1 融合点 | 已完成 |
| GN-004 三件套 | — | GN-004 | 审查结论 | 0b23c678-89d3-4e2b-9166-015f4cc2803e | spec.md 三段交接（实现阶段补 current-note.md） | S0 | 已完成 |
| GN-004 T1.8 [V] 迁移冻结 | — | GN-004 | 迁移契约冻结审查 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | spec.md 三段交接 + current-note.md | T1 | 已完成 |
| GN-004 T2.4 [V] 契约新增授权 | — | GN-004 | 新增契约授权审查 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | spec.md 三段交接 + current-note.md | T2 | 已完成 |
| GN-004 融合定稿 | — | GN-004 | 融合审查结论 | 0b23c678-89d3-4e2b-9166-015f4cc2803e | spec.md §9.4 + current-note.md | S1 | 已完成 |
| S2-[V] GN-004 冻结审查 | — | GN-004 | 契约冻结审查结论 | 8f29baf0-9392-44f0-a9cc-ca9563a0f03a | spec.md §9.3 + current-note.md | S2 | 已完成 |
| GN-004 交付前 | — | GN-004 | 交付审查结论 | 12c7de21-9796-4d37-b426-0a16ed4afad5 | spec.md 三段交接（实现阶段补 current-note.md） | T16 | 已完成 |

## 4. 边界与约束（执行时强制）

- `contracts/` 既有 6 文件不得修改；新增 3 文件（`voicews_protocols.pyi`、`audio-project.schema.json`、`workstation-config.schema.json`）须主线程 GN-004 + AskUserQuestion 双闸门授权；变更走 s0601。
- 前端不得导入后端代码、不得复制 APP-Frontend 源码、不得引入 Electron。
- 所有落盘路径锚定项目根；禁相对路径与 `..` 拼接。
- 单 worker；重任务仅经有界队列/ProcessPool；状态留主进程。
- 不做鉴权/账号；默认 `127.0.0.1`；README 标注安全边界。
- 修复/优化先写 `.trae/documents/` 文档（rules-6），再改代码。
- 契约、离线包、性能证据、三重闸门证据为合流硬门禁。






