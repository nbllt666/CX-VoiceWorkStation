# 协议层 / MCP / SSE / 三层契约 一致性审查报告

- 审查日期：2026-11-28
- 审查范围：MCP 协议层（`workstation/mcp/*`）、CXFC 工具注册表（`workstation/protocols/tool_registry.py`）、SSE 事件层（`workstation/events/*`）、`contracts/` 全量 11 份契约 + README、以及对照实现（score / inventory / config / projects.store / svc.manifest / voice_refs.store / draft_registry / duet_pipeline / sovits_svc_infer）
- 审查性质：**只读静态审查**（未修改任何源码，未启动服务，未执行测试）

---

## 一、结论摘要

1. **协议的"单一真相源"骨架是真实的，不是文档宣称**：工具/提示/资源只在 `tool_registry.py` 定义一处，双传输（stdio / HTTP）共用同一个 `McpServer` 分发器，`command` 枚举直接从 `command-protocol.schema.json` 读取而非手写副本。这一层设计质量高于同类项目平均水平。
2. **但"契约可执行性"在最关键的一环断掉了**：`call_tool` 从不按 `inputSchema` 校验入参（`tool_registry.py:1600-1626`）。于是 18 个工具声明的 `required` / `enum` / `additionalProperties:false` 全部退化为注释，实际约束只存在于各 handler 的 if 判断里。这直接导致下面 P1-1 的参数位置错位无法被任何自动化手段发现。
3. **`music_edit_score` 声明的 `draft_id` 位置与实现不一致**（顶层声明、`args` 内读取）：按 schema 写的客户端在 21/22 个命令上必然收到 `COMMAND_ARGS_INVALID`。这是本次审查发现的影响面最大的功能缺陷。
4. **存在一条真实的任意文件读取链**：`cover` 工具的 `duet_submit` 分支未做 `data/input` 白名单校验，而工具描述明确宣称"限 data/input 白名单"；配合 `/call` 无鉴权、`/api/audio-files/duet` 可列举产物，构成"给出任意本地文件路径 → 处理后产物可下载"的链路。
5. **契约版本化流程有一个明确缺口**：`command-protocol.schema.json` 已升到 1.3.0，但 `contracts/README.md` 的变更注记只记到 1.2.0 / 2.1.0；配置契约 `music-config.schema.json` 声明的 5 个字段从未进入 `MusicConfig`，而是以字面量硬编码在 `draft_registry.py` 里——契约规则（rules-3 §三"禁止业务代码硬编码配置参数"）在实现层被绕过。
6. **MCP Streamable HTTP 的 GET 通道是空壳**：`McpSession.queue` 从未被任何代码写入，SSE 只发心跳，服务端主动消息通道不存在，且无 `Last-Event-ID` 重放。

统计：P0 = 1，P1 = 5，P2 = 9，P3 = 6（共 21 条）。

---

## 二、问题清单

> 严重度定义：**P0** 可被远程触发的安全缺陷或核心链路 100% 失败；**P1** 显著功能/契约缺陷，需在合流前修复；**P2** 契约漂移或鲁棒性缺口，可排期；**P3** 一致性瑕疵。

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P0 | `workstation/protocols/tool_registry.py:1218-1249`<br>`workstation/services/duet_pipeline.py:126-130` | `cover` 工具 `duet_submit` 分支对 `audio_path` **不做任何目录白名单校验**，只判断文件存在；产物落 `data/duet`，而 `data/duet` 属公开可列举的音频类别。等价于"任意本地文件（ffmpeg 可解码）→ 处理 → 通过 `/api/audio-files/duet/...` 下载" | 工具描述 `tool_registry.py:395` 明确写"（analyze/duet_submit 必填，限 data/input 白名单）"；`analyze` 分支确实走了 `cover_api._validate_input_path`（`:1186`），`duet_submit` 分支（`:1219-1246`）直接透传 `audio_path` 给 `duet_pipeline.create_duet_task`；`duet_pipeline.py:129` 仅 `Path(audio_path).is_file()`。对比 `yingmusic.py:429-441`、`seedvc.py:316-340`、`sovits_svc_infer.py:75-92` 均有 `is_relative_to` 白名单 | 在 `_handle_cover` 的 `duet_submit` 分支复用 `cover_api._validate_input_path`（与 analyze 同口径）；`duet_pipeline._normalize_params` 内再加一道 `data/input` 白名单（纵深防御），保持 API 与工具面同源 |
| P1 | `workstation/protocols/tool_registry.py:96-101` vs `:736-749` | `music_edit_score` 的 `draft_id` 声明在**顶层属性**，handler 却只从 `args` 里读；schema 与实参契约错位 | 声明：`:96-101` `"draft_id": {"type":"string", ...}`（顶层 properties）；读取：`:736` `draft_id = command_args.get("draft_id")`；`args` 校验用契约 `args_<command>`，其中 `args_create_draft` 是 `additionalProperties:false` 且无 `draft_id` 字段（`command-protocol.schema.json:55-62`），其余命令要求 `draft_id` 在 `args` 内（如 `:66`）。因此按顶层传 `draft_id` 的方案对 create_draft 被静默忽略、对其余 21 命令必报 `COMMAND_ARGS_INVALID` | 二选一并写死口径：①删除顶层 `draft_id` 属性、在 description 中声明"draft_id 属 args"；②或 handler 改为 `args.get("draft_id") or command_args.get("draft_id")` 并把 `draft_id` 从 args schema 的 required 中豁免。建议②（向后兼容），同时补一条"顶层 draft_id 生效"的测试 |
| P1 | `workstation/protocols/tool_registry.py:1600-1626` | `call_tool` 不按工具 `inputSchema` 做任何校验，18 个工具声明的 `required` / `enum` / `minimum` / `additionalProperties:false` **全部不可执行** | `call_tool` 仅做 "name 是否存在 / arguments 是否 dict" 两步（`:1610-1621`），随后直接 `await handler(args)`；全模块无 `jsonschema` 引入（仅 `score.validate_score` 内部校验歌谱）。后果实例：`music_get_task` schema 只允许 `task_id`，handler 却接受 `song_id`（`:818`）；`music_edit_score` 传未知额外字段不会报错 | 在 `call_tool` 入口用 `Draft7Validator(definitions[<name>].parameters)` 校验（可按 `settings` 开关降级）；这样 `additionalProperties:false` 才具有约束力，也能自动拦住 P1-2 这类错位 |
| P1 | `contracts/voicews_protocols.pyi:186-191`<br>`contracts/voicews_protocols.pyi:154-178`<br>`tests/test_protocol_contract.py:93,136-148` | 接口存根与实现/测试三方漂移：①`handle_mcp_request` 存根标注返回 `dict` 且 Raises `NotImplementedError`（"本版本不实现 MCP 传输"），实现返回 `Any`（可为 list 或 None，`server.py:447-459`）；②存根声明 `cxfc_list_tools/cxfc_list_skills/cxfc_call`，实现里对应的路由函数叫 `list_tools/list_skills/call_tool`（`cxfc_plugin.py:49,56,74`），**无同名符号**；③契约测试只断言"pyi 内部存在这些名字"，从不断言实现侧映射 | 测试 `:116-119` 只在 `ast` 里找函数定义；`:136-148` 的签名比对只覆盖 `_IMPLEMENTED_FUNCTIONS`（不含 4 个入口） | 删除 `NotImplementedError` 文案、把返回类型改为 `Any`；在 `cxfc_plugin.py` 增加 `cxfc_call = call_tool` 之类的显式别名（或改 pyi 名为实现名）；把 4 个入口纳入签名比对 |
| P1 | `contracts/music-config.schema.json:6,45-73`<br>`workstation/config.py:52-59`<br>`workstation/music/draft_registry.py:71-92` | 配置契约声明"对应 `workstation.config.MusicConfig`"共 12 字段，实际 `MusicConfig` 只有 7 个；新增 5 字段（`drafts_dir`/`draft_ttl_days`/`undo_stack_limit`/`default_vocal_gain`/`default_accompaniment_gain`）**以字面量硬编码在业务模块**，`config.default.json` 中亦不存在 | `config.py:52-59` 仅 7 字段（grep `drafts_dir` 于 `config.py` 无命中）；`draft_registry.py:71-77` `_CONFIG_DEFAULTS` 字面量；`:87-92` `_config_value` 永远走 `getattr(..., None)` 失败分支 → 用户即便在 `config.json` 写这 5 个键也**无法生效**（`get_settings().music` 无此属性） | 把 5 字段补进 `MusicConfig` 与 `config.default.json`（`drafts_dir` 需加入 `_PATH_FIELD_NAMES`），删除 `_CONFIG_DEFAULTS` 字面量；补一条"config.json 覆盖 drafts_dir 生效"的测试 |
| P1 | `workstation/mcp/http_router.py:59,244-258` | `GET /mcp`（SSE 通道）**没有任何服务端消息来源**：`McpSession.queue` 无写入点，流只产出 `retry`/`: connected`/`heartbeat`；同时不支持 `Last-Event-ID` 重放。MCP Streamable HTTP 的"server→client 通知通道"实际不存在 | 全仓 grep `session.queue|queue.put_nowait` 仅命中 `http_router.py:250`（消费）与 `events/bus.py`（不同总线）；`_sse_block` 支持 `event_id` 但调用处从不传（`:254`） | 要么实现（任务完成/草稿变更经 `events.bus` 桥接进 session queue），要么在 `initialize.capabilities`/文档中明确"不支持服务端通知"，避免客户端等待永不到来的消息；同时补 `Last-Event-ID` 处理 |
| P2 | `contracts/command-protocol.schema.json:4` vs `contracts/README.md:123-136` | 契约版本已 **1.3.0**（新增 `set_bpm`），但 `contracts/README.md` 的变更注记只到 1.2.0 / score 2.1.0，**无 1.3.0 条目**；README §1 清单表仍写 command-protocol 1.0.0 / score 2.0.0（该表虽被注记为"冻结态原文"，但注记段本身漏了 1.3.0） | `command-protocol.schema.json:4-5` `"x-version":"1.3.0"` 且 x-changelog 已写；`README.md:136` 结尾即 1.2.0 段；AGENTS.md §十三明确"契约升 1.3.0"，但未要求 README 登记 | 按 rules-3 §六（版本号/变更内容/原因/影响范围）在 README 追加 1.3.0 注记与回滚说明 |
| P2 | `workstation/music/draft_registry.py:115-130,179-186` | 命令清单是**手写元组**，与契约 enum 平行维护；若契约新增命令而元组未同步 → 该命令落 `COMMAND_UNKNOWN`；若元组有而契约无 → `definitions.args_<cmd>` 取不到，**静默降级为空 schema 放行 args 校验**（比拒绝更危险） | `:181-183` `schema = protocol["definitions"].get(f"args_{cmd}")`；`if schema is None: schema = {"type":"object"}`；当前两者一致（22 条），但无任何断言守护 | 改为 `_COMMANDS = tuple(protocol["properties"]["command"]["enum"])`（与 `tool_registry` 同一手法），或在导入期断言 `set(_COMMANDS) == set(enum)`；`args` 缺失时改为记录 warning 而非静默放行 |
| P2 | `workstation/services/svc/manifest.py:107-201` | 引擎清单校验**手写**，未引用 `contracts/svc-engine-manifest.schema.json`，导致契约中的字段级约束失效：`engine_id` 枚举、`health.timeout_s ≤ 600`、`sha256` 格式 `^$|^[0-9a-f]{64}$`、`additionalProperties:false`、`schema_version/sdk_version` 枚举均未校验 | 契约：`svc-engine-manifest.schema.json:36`（engine_id enum）、`:132-137`（timeout 1–600）、`:95-99`（sha256 pattern）、`:22`（additionalProperties false）；实现 `manifest.py:107-201` 全为 `isinstance`/`in` 手判，无 `load_contract_json` | 改为 `load_contract_json("svc-engine-manifest.schema.json")` + `Draft7Validator`，把 `reasons` 从 `ValidationError` 映射（保留现有可读文案），手写分支仅保留"文件存在性"这类 schema 无法表达项 |
| P2 | `workstation/api/protocol_status.py:116-142`<br>`workstation/config.py:110-122` | 配置契约中 3 个字段**无消费点**（dead config）：`mcp.protocol_version` 只被状态端点回显、从不参与协商；`protocols.status_enabled` / `protocols.settings_enabled` 从未被读取（端点无开关判断） | grep `protocol_version`：只有 `mcp/server.py:39-40` 硬编码 `SUPPORTED_PROTOCOL_VERSIONS` 与 `http_router.py:179-186`（从响应里摘），无 `get_settings().mcp.protocol_version`；grep `status_enabled|settings_enabled`：仅 `config.py:121-122` 定义，无读取 | 二选一：①让 `_initialize` 优先返回 `settings.mcp.protocol_version`（且校验其属于支持集）；②从契约与 dataclass 中删除，避免"契约字段无实现"的假闭合 |
| P2 | `workstation/music/score.py:80-90,136-168` | 歌谱契约 2.1.0 新增 `melody_name`，但 `Score` dataclass 与 `from_dict`/`to_dict` **未覆盖**该字段 → 任何走 dataclass 的路径会静默丢字段；同时模块 docstring 仍写"MAJOR 2.0.0" | 契约 `score-v2.schema.json:34-38`；`score.py:81-90` 字段列表无 `melody_name`；`to_dict`（`:136-168`）无输出；`score.py:2` 版本串 2.0.0。当前仅测试使用 `Score.from_dict`（`tests/test_score.py:445`），生产路径走裸 dict，故为**潜在**缺陷 | 补 `melody_name: str = ""` 字段并透传 from_dict/to_dict（`to_dict` 需在非空时才输出以保持"无默认值"语义）；同步 docstring 版本 |
| P2 | `workstation/mcp/http_router.py:287-293` | `DELETE /mcp` **未检查 `settings.mcp.enabled`**，而 `POST`（`:197-198`）与 `GET`（`:264-265`）均检查 → 禁用态下仍可关闭会话，行为不对称 | 三处对比即证 | 与 POST/GET 对齐加 503 判断 |
| P2 | `workstation/protocols/tool_registry.py:764-773,816-824,852-874,986-1027` | 工具层错误载荷**双形状并存**：结构化 `{code, message, details}`（`_error`）与裸字符串（`"参数 task_id 缺失或不是字符串"`）。MCP 侧 `isError=true` 只能给出文本，客户端无法稳定取错误码 | `_error()` 定义于 `:683-688`；混用处：`:768, 794, 797, 820, 823, 856, 872, 881, 1100, 1111, 1465`；`server.py:412-423` 的 `_error_text` 两种都兜但只用于 resources | 统一为 `{"success": false, "error": {"code","message"}}`，字符串仅保留在 `message`；为工具面定义一组 `CXFC_*` 错误码（当前 `COMMAND_*` 之外无统一码表） |
| P2 | `workstation/events/bus.py:57-69`<br>`workstation/events/sse.py:84-95` | 慢订阅者队列满时**静默丢弃最旧事件**，实时流不回传缺口信号；`resync` 只在"带 Last-Event-ID 重连"时可能触发，长时间在线的慢客户端会永久性丢数据且不自知 | `_deliver` 满则 `get_nowait` 丢弃（`:60-69`）；`stream()` 对实时分支无 gap 检测（`sse.py:91-95`） | 落盘丢弃计数（如在 heartbeat 中带 `dropped`），或满时主动 `yield _resync_block(...)` 并让客户端重取快照 |
| P3 | `workstation/mcp/http_router.py:208-214` | 批处理载荷中含 `initialize` 时，`handle_payload` 返回 **list**，导致 `isinstance(response, dict)` 为 False → **不建会话、不返回 `Mcp-Session-Id`**，客户端后续请求必然 400/404 | `:209-214`；`_is_initialize` 对 list 做了 any 判断（`:171-176`）但后续只处理 dict | 拆包：从批响应中取 `initialize` 的那一条建会话并回写头；或显式拒绝"批内含 initialize"（-32602） |
| P3 | `workstation/mcp/http_router.py:254`<br>`workstation/events/sse.py:50-52` | 心跳块不带 `id:`，SSE 的 `Last-Event-ID` 语义只对业务事件有效；`/mcp` 侧连业务事件都没有（见 P1-6） | 两处心跳模板均无 `id` 行 | 若需断点续传精确性，心跳带递增 id（可用当前 `bus.last_id`，不推进） |
| P3 | `workstation/protocols/tool_registry.py:469` | `project_edit.operation` 未声明 enum（仅 `minLength:1`），与 description 所列 `create\|list\|get\|update\|delete\|add_asset\|import_song` 不一致；未知 operation 才在 `projects/__init__.py` 兜底报错 | `:461-471`；`projects/__init__.py:7-52` 的 if/elif 链 | 加 `enum: [...]`（与实现保持一致），并让未知 operation 返回结构化 `PROJECT_OPERATION_UNKNOWN` |
| P3 | `workstation/protocols/tool_registry.py:818` | `music_get_task` handler 接受未声明的 `song_id` 作为 `task_id` 别名，声明面与实现面不一致（schema `additionalProperties:false` 本应拒绝） | `:818` `task_id = args.get("task_id") or args.get("song_id")`；schema `:207-218` 只列 `task_id` | 二者取一：把 `song_id` 写入 schema 描述，或删除兼容分支 |
| P3 | `workstation/mcp/stdio_server.py:197-214` | 兜底循环为每条 stdin 行 `run_until_complete`，关闭时 `loop.close()` 不取消未完成任务；长任务被中断时线程池中的 `urllib` 请求仍会跑完（进程可能延迟退出） | `:197-213` | `loop.shutdown_asyncgens()` + 兜底 `asyncio.gather(..., return_exceptions=True)`；或改用 `asyncio.run` 单个主协程 |
| P3 | `contracts/workstation-config.schema.json:143` vs `contracts/music-config.schema.json:17` | 同名语义字段默认值口径不一：`music.soundfont_path` 契约写"空串表示无 soundfont，**走静音伴奏**"，`music-config.schema.json` 写"空串=未配置（渲染时按现状行为**报错提示**）" | 两处 description 直接冲突 | 统一为一种行为并在两契约中同文 |

---

## 三、漂移对照表

### 3.1 契约 → 实现（契约有、实现未覆盖/未执行）

| 契约条目 | 契约要求 | 实现现状 | 判定 |
|---|---|---|---|
| `voicews_protocols.pyi:186-191` | `handle_mcp_request` 返回 `dict`，Raises `NotImplementedError` | 返回 `Any`（dict/list/None），不抛（`server.py:447-459`） | 漂移（P1-4） |
| `voicews_protocols.pyi:154-178` | 声明 `cxfc_list_tools/cxfc_list_skills/cxfc_call` | 实现为 `list_tools/list_skills/call_tool`（`cxfc_plugin.py:49,56,74`） | 漂移（P1-4） |
| `music-config.schema.json:45-73` | 5 个新增字段属 `MusicConfig`、随 auto_fill 生效 | 硬编码于 `draft_registry.py:71-77`，`MusicConfig` 无字段 | 漂移（P1-5） |
| `workstation-config.schema.json:328-332` | `mcp.protocol_version` 参与协商 | 未被读取，`server.py:39-40` 硬编码支持集 | 漂移（P2） |
| `workstation-config.schema.json:347-362` | `protocols.status_enabled/settings_enabled` 开关 | 无消费点 | 漂移（P2） |
| `svc-engine-manifest.schema.json:22,36,95-99,132-137` | 枚举/格式/上限/additionalProperties | `manifest.py:107-201` 手写校验，以上约束全部缺失 | 漂移（P2） |
| `score-v2.schema.json:34-38` | `melody_name` 可选字段 | `Score` dataclass 与 to_dict 未覆盖 | 漂移（P2，潜在） |
| 全部 18 工具 `parameters` | `required/enum/minimum/additionalProperties` | `call_tool` 不校验 | 漂移（P1-3） |
| `command-protocol.schema.json:4` (1.3.0) | 版本变更须登记 | `README.md` 缺 1.3.0 注记 | 漂移（P2） |

### 3.2 实现 → 契约（实现产生/接受、契约未声明）

| 实现位置 | 实现行为 | 契约现状 | 判定 |
|---|---|---|---|
| `tool_registry.py:818` | `music_get_task` 接受 `song_id` | schema 只声明 `task_id` | 实现超集（P3） |
| `tool_registry.py:818`、`draft_registry` 各命令 | 命令 `args` 内的 `draft_id` 为事实必填 | 工具 schema 把 `draft_id` 放顶层 | 双写口径（P1-2） |
| `draft_registry` 各 handler | 错误码来自契约 10 枚举 | 工具层另有 `COVER_*`/`SVC_*`/`UPLOAD_*`/`EXPORT_*`/`PROJECT_*` 等**未在任何契约登记**的错误码（`tool_registry.py:1074,1088,1161,1248,1306,1337,1426,1437`） | 错误码表未契约化（P2-11 的延伸） |
| `duet_pipeline.py:126-130` | 接受任意可读路径 | `cover` 工具描述宣称限 `data/input` | 文档/实现冲突（P0） |

### 3.3 枚举/范围抽查（一致项，抽样确认无漂移）

| 项 | 契约 | 实现 | 结果 |
|---|---|---|---|
| 命令总数 | 22（enum `command-protocol.schema.json:32-39`） | `draft_registry._COMMANDS` 22 条（`:115-130`）；工具描述含 `set_bpm`（`tool_registry.py:87`） | ✅ 一致（但无断言守护，见 P2） |
| 工具总数 | 18（`voicews_protocols.pyi:14-20`） | `_FULL_TOOL_DEFINITIONS` 18，`_TOOL_HANDLERS` 18（`:1478-1497`），`tests/test_protocol_contract.py:151-159` 校验 | ✅ 一致 |
| GM 音色 | 16 组 × 8（`music-inventory.schema.json:11-53`） | `_group()` 强制 `start + i`（`inventory.py:31-41`），import 期 schema 自检（`:286-302`） | ✅ 一致 |
| 鼓键 midi 范围 | 35–81（`music-inventory.schema.json:92-96`） | 实现 36–51（`inventory.py:234-243`） | ✅ 在范围内 |
| 节奏型 | `block_chords/arpeggio/root_eighth/rock_4beat` | `inventory.py:209-230` 四项同名 | ✅ 一致 |
| BPM 上限 | `args_set_bpm.bpm ≤ 400`（`command-protocol.schema.json:241`） | args 由契约 validator 校验（`draft_registry.py:179-186`） | ✅ 一致（但仅 args 层；`create_draft` 种子 `bpm` 走 score schema，无 400 上限） |
| 音频类别 | `songs/svc-results/duet/projects`（`tool_registry.py:239`、`protocol_status.py:34`、`server.py:50`） | 三处字面量重复 | ⚠️ 值一致但**三处独立字面量**，建议收敛为单常量（P3，未单列） |
| MCP 协议版本 | `workstation-config` 默认 `2025-06-18` | `SUPPORTED_PROTOCOL_VERSIONS` 三项（`server.py:39`） | ✅ 默认值一致（协商不看配置，见 P2） |

### 3.4 `$defs` / `definitions` 可解析性与 additionalProperties 策略

| 检查项 | 结论 |
|---|---|
| `command-protocol` 的 `#/definitions/*` 引用 | 全部可解析（`draft_id/track_ref/note_id/pitch/beats/offset` 均在 `definitions` 内），且实现侧已改用 `referencing.Registry` 承载根文档（`draft_registry.py:166-188`），解决了 jsonschema≥4.18 的 RefResolver 弃用问题 ✅ |
| `score-v2` 内嵌副本 | 与契约逐字节比对测试守护（`score.py:216-219` 注释 + `tests/test_score.py`）✅ |
| `audio-project` 的 `#/definitions/track|clip|asset` | 可解析，且 `store.py:41-46,156-168` 用 `Draft7Validator + FormatChecker` 严格校验（含 `format: date-time`）✅ |
| `additionalProperties:false` 覆盖面 | 契约侧：command-protocol（根 + 全部 args_* + draft_file）、score-v2（根 + melody/chords/track/event）、audio-project（四层）、svc-engine-manifest（全部子对象）、voice-ref（全部子对象）、music-inventory（多数子对象）、enginepack-lock（files/pip 例外）——策略一致 ✅ |
| `additionalProperties` 的实际效力 | **契约层一致，运行时一半失效**：`audio-project`/`voice-ref` 走 jsonschema（有效）；MCP 工具入参、`engine.json`（手写校验）无 `additionalProperties` 约束（无效） ❌ |
| 交叉引用外部文件 | 契约之间**无 `$ref` 跨文件引用**（score-v2 与 command-protocol 靠 description 互指），因此不存在跨文件解析失败风险，但也意味着"快照形状"只能靠文字约定 ✅/⚠️ |

---

## 四、亮点

1. **枚举不复制**：`tool_registry.py:46-61` 直接从 `command-protocol.schema.json` 读 `command.enum` 给工具参数用，契约改动即工具面同步——这是正确的防漂移手法（对照 P2 中 `draft_registry._COMMANDS` 的手写元组，说明团队已知道怎么做，只是没贯彻）。
2. **import 期自检**：`inventory.py:286-302` 在模块导入时用契约 schema 校验常量实例，失败即 `ImportError`；`score.py` 内嵌副本靠逐字节比对测试守。契约不是文档，是有执行点的。
3. **stdout 洁净度合格**（致命项排查结论：无污染）：`stdio_server.py:324-331` 日志固定 `sys.stderr`，`:159-161` 明确规定"stdout 只允许单行 JSON"，全仓 `print(` 仅出现在 `workstation/tools/` 的两个独立 CLI（`check_music_deps.py:30,34`、`setup_singing_engine.py:35`），不被 stdio 运行时导入 → **无日志污染 stdout 的事实风险**。
4. **双传输共用一套分发**：`McpServer` 传输无关，stdio 只注入 `HttpToolBridge`（`stdio_server.py:79-144`），不存在第二套注册表；`initialize` 能力声明两传输同源（`server.py:197-215`）。
5. **路径穿越防护到位**（除 P0 一处）：`_resolve_within`（`tool_registry.py:1142-1151`）、`project_dir` 的 id 正则 + `is_relative_to`（`projects/store.py:101-112`）、上传仅用扩展名 + uuid 命名（`tool_registry.py:1421-1459`）、sovits 默认白名单锚 `data/input` 绝对路径（`sovits_svc_infer.py:75-79`）。
6. **SSE 订阅生命周期正确**：`events/sse.py:96-97` 在 finally 中 `unsubscribe`，重放与实时投递用 `yielded_id` 去重（`:72-95`），并发投递经 `call_soon_threadsafe`（`bus.py:112-116`）——无监听器泄漏、无跨线程队列误用。
7. **契约测试真的在跑**：`tests/test_protocol_contract.py:151-159` 断言 18/6/3/3 与 handler 集合完全相等，`test_pyi_signature_matches_implementation` 做参数级比对（覆盖范围见 P1-4 的缺口）。

---

## 五、未覆盖部分（本轮未验证，不计入可信结论）

| 项 | 原因 | 建议后续动作 |
|---|---|---|
| 上述所有结论的**运行时表现** | 只读静态审查，未启动服务、未跑 `pytest`、未用真实 MCP 客户端握手 | 合流前由实现方按每条"修复建议"补测试并实跑（含 `pytest tests/test_protocol_contract.py tests/test_mcp_stdio.py`） |
| `handle_mcp_request` 在 SDK 主路径下的真实握手（`stdio_server.py:222-306`） | 本机是否安装 `mcp` SDK 未验证（注释称"实测 SDK 未安装"） | 装 SDK 后跑一次 initialize/tools/list 双向抓包 |
| `cover.duet_submit` 旁路的**实际可利用性** | 需确认分离引擎权重是否就位（`separation_ready()` 未就位时该分支返回 `SEPARATION_UNAVAILABLE`，P0 的触发门槛因此提高，但逻辑缺陷成立） | 在分离可用的环境下复现一次；无论如何应按建议补白名单 |
| `music_import_musicxml` 的 XXE / 实体扩展风险 | 未审 music21 的 XML 解析器配置 | 单独做一次输入构造测试（`<!DOCTYPE ... SYSTEM ...>`） |
| 前端 TypeScript 类型与 `contracts/*.schema.json` 的一致性 | 不在本审查域（后端协议层） | 交给前端域审查 |
| `enginepack` CLI 与 `enginepack-lock` 的实际校验路径 | 未读 `tools/` 下打包脚本 | 纳入运维/发布域审查 |
| `workstation-config.schema.json` 与 `config.default.json` 的逐字段等价性 | 仅验证了 3 个字段（`draft*`/`gain*`/`input_dir`/`host`），未做全量比对 | 依赖既有 `test_config_schema_is_valid_draft7_and_accepts_defaults`（`tests/test_protocol_contract.py:167-175`）已覆盖"默认配置合法"，但**未覆盖"schema 每个 default 与 default.json 逐值相等"** |
