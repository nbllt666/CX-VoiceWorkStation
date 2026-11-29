# S2 三层契约（s0201 产出）—— **已冻结（2026-07-24）**

> 状态：**契约已冻结，为下游唯一真相源**。[V] 双重闸门已通过：闸门1 GN-004 完整复审警示放行（无阻断无 SOFT_BLOCK，OBS-1~4 已处置/登记）；闸门2 人类裁决=批准冻结 + **public/ 不落位**（契约留插件本地，S4 在 score.py 等实现层落地，经 CXFC 工具 parameters 向 agent 发布；主系统 public/ 保持零触碰）。下游可消费：s0202（预生成 Mock）、s0203（模块拆分）。

## 三段交接

### (1) 工程过程
1. 读取定稿 `schemes/merged.md`（方案 B 基座 + A/C 契约细节）锁定实体/接口/配置边界。
2. 核对现状实体：score.py（v1 SCORE_SCHEMA）、cxfc_plugin.py（CXFC 工具面与 SCORE_SCHEMA 发布方式）、config.py（MusicConfig 现状字段）、song_pipeline.py（增益默认常量 1.0/0.8）、public/schema/README.md（主系统契约区现状：无插件级契约先例）。
3. 抽取三层契约骨架并补齐字段/异常/默认值（本目录 5 文件）。
4. 主线程一致性自检（§3 交叉核对表）：发现 undo/redo 空栈行为缺口 → 已补录 command-protocol x-notes。
5. **GN-004 首轮审查（2026-07-24）：阻断**——command-protocol.schema.json L220 杂散引号（`"minLength": 1"}`）致 JSON 解析失败。审查 OBS 明细随跨会话上下文丢失，仅有阻断主因与"补登未登记裁决、注释计数"两项可回溯。
6. **阻断修复（2026-07-24）**：删除 L220 杂散引号（1 字符）；同步修正本 README 注释计数 5→6 条（§1 表）。重跑程序化校验全过：4 契约 json.loads ✅ / 命令 enum↔args_* 定义 20↔20 一一对应 ✅ / 非 create 命令均 required draft_id ✅ / 4 契约 draft-07 元 schema 校验 ✅（脚本留痕：%TEMP%/validate_contracts.py，输出 "ALL PASS"）。

### (2) 交接状态
- 数据契约（score-v2 / command-protocol / music-inventory）：**已冻结**
- 接口契约（voicews_music.pyi）：**已冻结**
- 配置契约（music-config.schema.json）：**已冻结**
- [V] 闸门 1（GN-004 完整复审）：**已通过（警示放行）**
- [V] 闸门 2（人类裁决）：**已通过（批准冻结；public/ 不落位）**
- s0202 预生成 Mock / s0203 模块拆分：**已解锁，可消费本契约**

### (3) 最终结果
- 产出物：本目录 5 契约文件 + 本 README（含一致性结论与补齐边界记录）——**冻结态，变更须走 s0601**。
- 验证结论：主线程交叉核对 8 组一致性检查全部通过（§3）；GN-004 两轮审查（首轮阻断修复 → 完整复审警示放行）；程序化校验全过（json.loads / enum↔args 20↔20 / draft-07 元 schema）。
- public/ 未触碰（人类裁决不落位）；§7 待落位实体清单按裁决作废，仅保留为历史记录。

## 1. 契约清单

| 文件 | 层 | 版本 | 内容 |
|------|----|------|------|
| `score-v2.schema.json` | 数据 | 2.0.0（MAJOR） | 歌谱 v2：accompaniment_tracks 八字段 + events 四字段；v1→v2 迁移规则（x-migration） |
| `command-protocol.schema.json` | 数据 | 1.0.0 | 20 命令 args 形状 + command_result + draft_file + 10 错误码 + 6 条协议语义注释 |
| `music-inventory.schema.json` | 数据 | 1.0.0 | GM 16 组 128 音色 / 节奏型枚举 / 鼓键映射的清单形状（常量数据为实例） |
| `voicews_music.pyi` | 接口 | — | 5 模块边界：score（演进）/inventory（新增）/arranger（新增）/draft_registry（新增）/accompaniment（改造） |
| `music-config.schema.json` | 配置 | 1.1.0（MINOR） | MusicConfig 12 字段（现状 7 + 新增 5）+ auto_fill 规则 |

## 2. 对外暴露面（REST / CXFC）

- **REST 端点**（挂 `workstation/api/music.py`）：`POST /drafts`（=create_draft）、`GET /drafts`（=list_drafts）、`GET /drafts/{id}`（=get_draft）、`DELETE /drafts/{id}`、`POST /drafts/{id}/commands`（=execute_command 唯一编辑入口）。请求/响应体 = command-protocol 对应形状。
- **CXFC 工具面**（`cxfc_plugin.py` 演进）：`music_edit_score`（{draft_id?, command, args}，command 缺省=create_draft 语义需实现时明确——见 §4.7）、`music_list_instruments`（返回 inventory 实例）、`music_validate_score`（parameters.score 引用 SCORE_SCHEMA_V2）、`music_sing`（新增 draft_id 与 score 二选一）、`music_get_task`/`music_list_songs`（不变）。技能 `virtual-singer-compose` 模板改命令流指引（S4 同步）。

## 3. 一致性自检结论（主线程，8 组交叉核对全过）

| # | 核对项 | 结论 |
|---|--------|------|
| 1 | command_result.snapshot / draft_file.score ↔ score v2 形状 | ✅ 引用一致 |
| 2 | args_add_note/update_note.patch 字段 ↔ melody（lyric 专属）/events（offset、velocity 专属）分界 | ✅ 一致 |
| 3 | style/鼓键名枚举真源 ↔ music-inventory（score v2 不硬编码 enum，数据层扩展不改 schema） | ✅ 一致 |
| 4 | validate_score 追加校验（轨 id 唯一、鼓键名合法）↔ schema 无法表达项的分层 | ✅ 职责分层一致 |
| 5 | arranger.resolve_style 回退（-1→rock_4beat，其余→block_chords）↔ score v2 style 描述 | ✅ 一致 |
| 6 | accompaniment 多轨结构（format 1/跳 9/CC7·CC10 直写/鼓组通道 9）↔ merged.md §7 | ✅ 一致 |
| 7 | .pyi 引用的 undo_stack_limit/draft_ttl_days/增益默认 ↔ 配置契约新增字段 | ✅ 一致（1.0/0.8 与现状常量对齐） |
| 8 | 10 错误码 ↔ 20 命令失败路径全覆盖 | ✅ 覆盖（§5 表） |

## 4. 契约层补齐边界（merged.md 未细化、本层自主裁决——GN-004 重点核对区）

1. **note_id 寻址**：轨内事件序号（melody 数组序 / events offset 升序后数组序）。理由：歌谱数据不引入 id 字段污染（merged.md §2 字段表无 id），服务端单时钟下序号语义无并发漂移。
2. **chord 寻址**：数组序号 index（merged.md 原文 "index/chord_id" 二选一，取 index 与 note_id 口径统一）。
3. **style 不做 schema enum 硬编码**：节奏型可扩展为数据层变更（MINOR 以下），免改歌谱 schema；非法 style 由 arranger/命令层报 STYLE_UNKNOWN。
4. **auto + style="" 回退**：program=-1→rock_4beat，其余→block_chords（score v2 描述与 arranger.resolve_style 双处锚定）。
5. **undo/redo 空栈**：空操作成功（success=true，快照与 version 不变），不报错误码。
6. **drafts_dir 默认 `data/music/drafts`**：merged.md 逻辑路径 `workspace/music/drafts` 的具体化，对齐 VoiceWorkStation 现有 data/ 惯例。
7. **music_edit_score 的 draft_id 缺省语义**：参数表 {draft_id?, command, args} 中 draft_id 可缺省——契约层明确：仅 command=create_draft 时允许缺省，其余命令缺省报 COMMAND_ARGS_INVALID。（实现时写入工具 description）
8. **空白草稿占位**：create_draft 无种子时 melody 置一个 C4 全音符占位（满足 score v2 melody minItems=1），首个 add_note 时替换。
9. **arrange_events 空 chords**：返回空事件列表（静音轨），不报错——与 chords 允许空数组的 v1 设计一致。
10. **command_result.result 字段**：merged.md §3.2 结果形状 `{success, draft_id, version, snapshot, changed_paths, error?}` 之外新增可选 `result` 字段，承载 add_track→track_id / arrange_track→events / validate_draft→valid,errors / submit_draft→task_id（功能依据：merged.md §5.2 示例要求编排/建轨返回生成物）。GN-004 复审 OBS-1 指出后补登（2026-07-24），契约本体不变。

## 5. 错误码与异常契约

| 错误码 | 触发 | payload |
|--------|------|---------|
| SCORE_VALIDATION_FAILED | 歌谱校验失败 | errors 逐条（含字段定位） |
| DRAFT_NOT_FOUND | draft_id 不存在/已清扫 | draft_id |
| COMMAND_UNKNOWN | command 不在 20 枚举内 | 可用命令清单 |
| COMMAND_ARGS_INVALID | args 未过对应 schema | 逐条可读错误 |
| TRACK_NOT_FOUND | track 寻址失败 | track |
| NOTE_NOT_FOUND | update/move/set_lyric 的 note_id 越界（delete 幂等豁免） | track + note_id |
| CHORD_NOT_FOUND | update/delete_chord 的 index 越界 | index |
| STYLE_UNKNOWN | style 非法或 applies_to 冲突 | style + 可用枚举 |
| TRACK_MODE_INVALID | 对 manual 轨 arrange_track | track_id + mode |
| SUBMIT_FAILED | 提交合成流水线失败 | 可读原因 |

Python 层异常约定（.pyi）：pitch_to_midi/resolve_drum_key/arrange_events 抛 ValueError（附可读消息）；render_accompaniment 抛 RuntimeError；validate_score/migrate_v1_to_v2/execute_command 不抛（失败走返回值/CommandResult）。

## 6. 契约可验证性（rules-3 §五）——S5 测试套件要求

- **数据契约用例**：score v2 正/反例（含 v1 迁移正反例、轨 id 重复反例、鼓键名反例）；20 命令 args 正/反例；inventory 实例过 schema。
- **接口契约签名匹配用例**：实现模块逐函数对照 .pyi 签名（含 Raises 路径）。
- **配置契约用例**：默认值填充（空配置→12 字段全补齐）、未知字段拒绝。
- **rubric**：上述用例全部 PASS = 契约有效；GN-004 交付前审查验证。
- **self_test**：本层为契约规范文本，自身无可执行测试；测试套件随 S4 实现产出并在 S5 执行。

## 7. 待落位实体（**已按人类裁决作废：不落位 public/**，本表仅保留为历史记录）

> 闸门2 裁决（2026-07-24）：契约留 VoiceWorkStation 插件本地，主系统 public/ 零触碰；经 CXFC 工具 parameters 向 agent 发布。下表不再执行。

| 实体 | 目标位置 | 授权要求 |
|------|---------|---------|
| score-v2.schema.json 副本 | `public/schema/score_v2.schema.json`（建议名） | 🔴 public/ 写入，需人类显式授权 + s0601 流程（含 CHANGELOG 登记） |
| music-inventory.schema.json 副本 | `public/schema/music_inventory.schema.json`（建议名） | 🔴 同上 |
| command-protocol.schema.json 副本 | `public/schema/music_command_protocol.schema.json`（建议名） | 🔴 同上 |
| voicews_music.pyi 副本 | `public/interface_stub/voicews_music.pyi` | 🔴 同上 |
| music-config.schema.json 副本 | `public/config_template/voicews_music_config.schema.json`（建议名） | 🔴 同上 |

**落位归属说明**：主系统 `public/schema/README.md` 现有清单全部是 CX-O-SERVER 核心结构，无插件级契约先例。歌谱契约经 CXFC 工具 parameters 向主系统 agent 发布，具备公共真相性质；但是否纳入主系统 public/ 由人类在 [V] 闸门裁决（备选项见 AskUserQuestion）。实现层源真理（score.py 内嵌常量等）在 S4 按本契约落地，无论 public/ 裁决结果如何。

## 8. 未闭合项

| 项 | 性质 | 接续 |
|----|------|------|
| [V] 闸门 1：GN-004 独立审查 | 程序硬约束 | 本 README 完成后立即拉起 |
| [V] 闸门 2：人类裁决（契约冻结 + public/ 落位授权） | 程序硬约束 | GN-004 通过后拉起 |
| REST 端点逐字段形状（HTTP 层包装） | 非阻断，S4 实现时按 command-protocol 直接映射 | S4 T5 |
| 前端组件接口（StaffScore props / dispatch 签名） | merged.md §6 已定义行为契约，TypeScript 类型在 S4 前端任务中产出 | S4 T7/T8 |

## 9. 下游接续入口

- **闸门通过后**：s0202 生成预生成 Mock（以 score v2 + command-protocol + inventory 为输入，产出 mock 端点/常量数据，供前端 T7 与后端并行开发）；s0203 按 merged.md §10 任务拆分（T1–T9）落模块拓扑与 AGENTS.md。
- **闸门未过**：按审查/裁决意见修正本目录契约，重走一致性自检。
- **设计回溯**：任何契约字段争议以 `schemes/merged.md` 为最终设计依据；§4 补齐边界如被推翻，需同步修订对应契约文件并复跑 §3 核对表。

## 变更注记（2026-11-28，s0601）

> 本节记录冻结后的一次 MINOR 变更；上方 §1–§9 保留 2026-07-24 冻结态原文，其中「20 命令」等计数为当时事实。

- `command-protocol.schema.json`：**1.0.0 → 1.1.0（MINOR，只增不改）**。新增第 21 命令 `rename_track`（`args={draft_id, track_id, name}`，`name` minLength=1；同名重复=空操作成功，`version` 不增、`changed_paths=[]`），`x-notes` 幂等清单加入该命令；既有 20 命令的签名、args 与语义不变。
- 原因：作曲工作区需要轨道重命名；此前协议无对应命令，UI 只能禁用。
- 影响：后端命令总线与 CXFC/MCP 工具描述同步（21 命令）；歌谱 v2、错误码与其余契约不变。
- 回滚：删除枚举 `rename_track`、`definitions.args_rename_track` 与 x-notes 条目，版本回 1.0.0。

- `command-protocol.schema.json`：**1.1.0 → 1.2.0（MINOR，只增不改）**。`rename_track` 的 `track_id` 语义扩展为「伴奏轨 id 或 `"melody"`」；`track_id="melody"` 时改写 `score.melody_name`，同名重复仍为空操作；未知 id 继续报 `TRACK_NOT_FOUND`。
- `score-v2.schema.json`：**2.0.0 → 2.1.0（MINOR，只增不改）**。新增可选属性 `melody_name`（`string`，`minLength=1`，无默认值；缺省视为「主旋律」）。不参与必填校验，不改变既有字段与迁移语义。
- 原因：真实创作流程中主旋律名为固定「主旋律」，用户无法命名；且长标题/多角色作品需要区分主唱。改名走既有 `rename_track` 命令，故无需新增命令或错误码。
- 影响：后端 `workstation/music/score.py` 内嵌 schema 与 `draft_registry._cmd_rename_track`、CXFC 工具描述、前端 `Score` 类型 / 轨道面板 / Mock 同步；`tests/test_score.py` 的契约逐字比对守护两处副本一致。
- 回滚：删除 `melody_name` 属性与 `track_id="melody"` 分支，版本回退至 1.1.0 / 2.0.0。

## 变更注记（2026-11-28，s0601，第二轮）

- **版本**：`command-protocol.schema.json` 1.3.0 → **1.4.0**；`workstation-config.schema.json` 1.2.0 → **1.2.1**。
- **变更内容**：
  - `args_submit_draft` 新增 4 个可选字段 `engine` / `voice_ref_id` / `reference_audio_path` / `voice_bank`（MINOR，只增不改）；`engine` 由服务端映射为流水线形参 `svc_engine`。
  - `server.cors_origins` 默认值移除 `"null"`（PATCH，仅默认值；字段与类型不变）。
- **变更原因**：作曲页提交合成时携带引擎与音色参数，旧 `args_submit_draft` + 注册表白名单会丢弃这些参数导致通道错配；`"null"` 是沙箱 iframe / `file://` 页面的 Origin，在无鉴权前提下等于向任意网页开放本机 API。
- **影响范围**：`workstation/music/draft_registry.py`（`_SUBMIT_PARAM_MAP`）、`workstation/config.py`、`config.default.json`、`tests/test_draft_registry.py`、`tests/test_config_contract.py`；前端 `SynthesizeParams` 已含对应键，无需改调用形状。
- **回滚锚点**：删除 4 个新增字段、`_SUBMIT_PARAM_MAP` 还原为 5 键白名单，版本回 1.3.0；`cors_origins` 三处默认值恢复 `"null"`，版本回 1.2.0。回滚后 P0-1/P0-4 重新开放。

## 变更注记（2026-11-28，s0601，第二轮补登：1.3.0）

> 该次变更当轮只写进了 `x-changelog`，未在 README 留四字段注记（复核项 #60）。此处按实际实现补登，内容不构成新的契约变更。

- **版本**：`command-protocol.schema.json` 1.2.0 → **1.3.0**（MINOR，只增不改）。
- **变更内容**：命令枚举新增第 22 条 `set_bpm`（`args={draft_id, bpm}`，`bpm` 为 `number`、`exclusiveMinimum=0`、`maximum=400`（UI 侧收敛在 30–300，契约上限 400 为硬边界），幂等：同值重复写入返回 `success=true`、`version` 不增），`x-notes` 幂等清单同步加入；既有 21 命令的签名与语义不变。
- **变更原因**：走带 BPM 与草稿 BPM 曾各存一份，前端改走带速度不会落到 `score.bpm`，导出/合成仍用旧速度；需要单一真相源命令。
- **影响范围**：`workstation/music/draft_registry.py`（`_cmd_set_bpm`）、`workstation/api/music.py`（命令分发无需改）、CXFC `music_edit_score` 工具描述（22 命令）、前端 `commands.ts` 命令类型与走带组件、`tests/test_draft_registry.py`。
- **回滚锚点**：删除 `set_bpm` 枚举项 + `definitions.args_set_bpm` + `_cmd_set_bpm` 与 x-notes 条目，版本回 1.2.0；前端走带恢复「只改本地状态」旧行为。

## 变更注记（2026-11-29，s0601，第三轮）

- **版本**：`command-protocol.schema.json` 1.4.0 → **1.4.1**（PATCH，仅文本补登）。
- **变更内容**：`x-error-codes` 补登 arrange_track 的两类复用错误码载荷——(1) 和弦解析失败复用 `SCORE_VALIDATION_FAILED`：`details.reason="CHORD_UNSUPPORTED"` + `details.chord`；(2) 拍数/生成事件数超限复用 `COMMAND_ARGS_INVALID`：`details.reason ∈ {arrange_beats_limit, arrange_events_limit}` + `total_beats`/`limit`（+`generated_events`）。`x-notes` 以「arrange_track 失败分流（四条路径）」统一描述和弦/节奏型/manual 轨/超限；不新增枚举成员、不改字段与形状。
- **变更原因**：`draft_registry.py` 在 arrange_track 捕获 `ChordParseError` 后返回 `SCORE_VALIDATION_FAILED` + `reason=CHORD_UNSUPPORTED`（P1 #11 统一和弦解析器后的既定实现），超限时返回 `COMMAND_ARGS_INVALID` + `arrange_beats_limit`/`arrange_events_limit`，而契约文本只描述 `STYLE_UNKNOWN`/`args 校验`，调用方无法据此定位（复核项 N-9 + GN-004 F4）。原计划新增独立顶层错误码（MINOR），复核后否掉：实现从不产生顶层 `CHORD_UNSUPPORTED`，新增枚举会声明一个永不出现的码并迫使前端白名单/文案跟着改，故按描述修正记 PATCH。
- **影响范围**：仅契约文本与本文档；`workstation/music/draft_registry.py:952-998`、`workstation/music/chord.py`、`workstation/music/arranger.py` 的运行时行为不变；前端 `commands.ts` 错误码白名单无需变更。
- **回滚锚点**：`x-version` 回 1.4.0，删除 `SCORE_VALIDATION_FAILED` 条目内新增文本与 `x-notes` 末条、本节注记；无数据/接口影响。

### `enginepack-lock.schema.json` 1.0.0 → 1.1.0（MINOR，校验收紧）- **变更内容**：`files[].path` 由 `minLength: 1` 收紧为 `^(payload/.+|pack\.meta\.json)$`，并以 `not.pattern` 拒绝任何 `..` 段；盘符与绝对路径因不匹配前缀正则被拒。安装器 `_payload_entries()` 同步改为「非 `payload/` 条目只放行 `pack.meta.json`，其余整包拒绝」（此前静默跳过）。
- **变更原因**：契约层此前对包内路径零约束，越界拦截只存在于安装器单点实现；且 `lock.files` 里未知根级条目被静默跳过，与 `deletions.json` 的整包拒绝口径不对称（复核项 #15 残余）。
- **影响范围**：`tools/install_svc_engine.py`、`tools/verify_enginepack.py`（经 schema 校验生效）、`tools/build_enginepack.py`（产出本就合规）、`tests/test_protocol_contract.py`、`tests/test_install_svc_engine.py`。合法包形状零变更（真实包 = `payload/*` + `pack.meta.json`）。
- **回滚锚点**：`x-version` 回 1.0.0、删除 `path` 的 `pattern`/`not`；安装器恢复「非 `payload/` 一律跳过」；两处测试用例回退。

## 变更注记（2026-11-29，s0601，第四轮）

- **版本**：`audio-project.schema.json` 1.0.0 → **1.1.0**（MINOR，只增不改；`required` 不变）。
- **变更内容**：新增可选属性 `revision`（`integer`、`minimum: 1`、`default: 1`）。服务端每次成功写入 `revision += 1`；`GET` 回 `ETag: "<revision>"`，`PUT` 带 `If-Match` 且不匹配时返回 **412**（body 含当前 `revision`/`updated_at`）；不带 `If-Match` 保持 1.0.0 的覆盖行为并记 warning。旧工程文件缺该字段时按 1 补齐。
- **变更原因**：两个窗口/标签页同时编辑同一音频工程时，整体 PUT 会互相覆盖且本地脏标记被误清（P1 #63）；前端单飞只能防同窗口并发，必须有服务端版本令牌 + 条件请求。
- **影响范围**：`workstation/projects/store.py`、`workstation/api/projects.py`、`tests/test_projects.py`；前端 `features/timeline/{useProjectStore.ts,api.ts}` 与对应测试。歌谱草稿链路不受影响（命令总线单时钟串行）。
- **回滚锚点**：删除 `revision` 属性，`x-version` 回 1.0.0；后端去掉递增与 412 分支、前端去掉 `If-Match` 与冲突提示；回滚后多窗口覆盖问题重新开放。