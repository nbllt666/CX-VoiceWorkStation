# 用户旅程端到端走查报告（用户视角 / 静态追踪）

- 审查日期：2026-11-28
- 审查域：从「用户视角」逐条走查 6 条主流程，找断链、死胡同、状态不一致、文案误导
- 方式：**只读静态审查**（读代码追踪调用链，未启动服务、未执行测试）。凡属"读代码推断、须运行确认"的结论均标注 **待验证**
- 追踪深度：UI 事件 → store/hooks → API 客户端 → 后端路由 → 服务实现 → 返回渲染
- 未修改任何源码，仅新增本报告
- 相关同批报告：`05_frontend_compose.md`（作曲模块深度）、`10_tests.md`（Mock 全绿风险）、`01_backend_api.md`（路由契约）。本报告对已被上述报告记录的同类问题只做引用标注，不重复计数。

---

## 一、结论摘要

### 1.1 六条旅程闭环情况

| 旅程 | 覆盖范围 | 闭环判定 | 断点位置 | 关键严重度 |
|---|---|---|---|---|
| **A 作曲主流程**（新建 → 旋律 → 和弦 → 伴奏 → 试听 → 校验 → 导出） | 作曲工作区 | **半闭环（终点双断链）** | 「提交合成」必然参数校验失败；「导出」拿不到文件但提示成功 | P0 ×2 |
| **B 导入/保存/恢复**（MusicXML → 编辑 → 保存 → 刷新恢复） | 草稿库 / 工作区 | **闭环**（编辑即持久化，无显式"保存"） | 无断点；但 7 天 TTL 启动静默删草稿 | P1 ×1 |
| **C 音色库**（上传 → 分析 → 试听 → 在合成中选用） | 音色库 / 翻唱 / 作曲 | **半闭环** | 「在合成中选用」在翻唱页可用、在作曲页断链（同 A 的 P0） | P0 ×1、P1 ×1 |
| **D 翻唱**（上传 → 分离 → 音域分析 → 提交 → 进度 → 成品） | 翻唱页 | **闭环**（无"进度"，只有 spinner） | 无断点；无进度/无取消/300s 硬超时 | P1 ×1 |
| **E 合唱**（创建 → 轮询 → 结果） | 合唱页 | **闭环** | 无断点；重启即任务丢失且 404 后仍无限轮询 | P1 ×1、P2 ×1 |
| **F 模型页**（查看引擎 → 在线安装 → 进度 → 就绪切换） | 模型页 | **闭环**（失败路径完整；**无取消能力**） | 无断点；无取消入口 | P2 ×2 |

### 1.2 一句话结论

> 作曲主流程的**前半段（编辑链路）质量最高**（命令总线、版本守卫、乐观/回滚都有），但**终点两步（提交合成、导出）都是断的**，且其中一步还会给"成功"提示；音色库/翻唱/合唱/模型页四条旅程的主干都能走通，问题集中在**长任务无进度无取消**、**任务状态不持久**、**部分"分析/试听"结果的产物无法在前端播放**。

### 1.3 统计

- P0 = 2（均为旅程 A 终点，且同时打断旅程 C 的最后一跳）
- P1 = 6
- P2 = 12
- P3 = 7
- 合计 27 条（表内 1 条标注"待验证"；另有第十节 5 项需运行确认的清单；旅程 C 的第一行 P0 是 A#P0 的同源复现，不重复计数）

---

## 二、旅程 A：新建草稿 → 输入旋律 → 加和弦 → 加伴奏轨 → 试听 → 校验 → 导出

### 2.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| A1 | 新建草稿（草稿库在谱面面板内） | `app/panels/ScorePanel.tsx:120`（挂载 `DraftLibraryPanel`）→ `features/compose/DraftLibrary.tsx:233` → `hooks/useCreateDraft.ts:22` → `api/drafts.ts:11-13` → `stores/composerStore.ts` 的 `setDraft`（`useCreateDraft.ts:26`） | `api/music.py:311-314` `create_draft_endpoint` → `music/draft_registry.py` `create_draft` |
| A2 | 在谱面点一下插入音符 | `ScorePanel.tsx:44-60`（`handleAddNote`）→ `features/compose/StaffScore.tsx`/`JianpuScore.tsx` 的 `onAddNote` → `features/compose/music/commands.ts:69-100` `buildAddMelodyNoteCommands` | `api/music.py:362-380` `execute_command_endpoint` → `draft_registry.execute_command`（`draft_registry.py:1150-1200`） |
| A3 | 加和弦 | `features/compose/InspectorEditor.tsx:129-155`（`onAddChord`）→ `music/commands.ts` `buildAddChordCommand` → `useComposerCommands.ts:59` → `api/drafts.ts:27-42` | 同上 → `_cmd_add_chord` |
| A4 | 加伴奏轨（auto 模式自动配器） | `features/compose/TrackEditor.tsx:193` → `app/panels/TracksPanel.tsx:45` → `music/commands.ts:153-166` `buildAddTrackCommand` | 同上 → `_cmd_add_track`（auto 时内部 arrange） |
| A5 | 试听（走带播放） | `features/compose/TransportBar.tsx` → `features/compose/music/TransportProvider.tsx` → `features/compose/music/playback.ts`（本地 PolySynth 合成） | 无（纯前端合成音，不落盘） |
| A6 | 校验 | `app/panels/InspectorPanel.tsx:40-60` `dispatch('validate_draft')` → `features/compose/ValidationPanel.tsx` 渲染 | `draft_registry.py:1214-1217` `_cmd_validate_draft` → `validate_score` |
| A7 | 提交合成 | `features/compose/ComposeToolbar.tsx:131-137` → `features/library/SynthesizeDialog.tsx:190-201`（payload）→ `draftsApi.execute`（`api/drafts.ts:33-41`） | `api/music.py:362` → `draft_registry.execute_command` → `_get_args_validators()` 校验（`draft_registry.py:1170-1180`）→ `_SUBMIT_PARAM_KEYS`（`draft_registry.py:1220-1245`）→ `song_pipeline.submit` |
| A8 | 任务进度 | `stores/taskStore.ts:121-157`（轮询）+ `api/events.ts`（SSE）→ `features/library/TaskCenter.tsx:250-273` | `api/music.py:164-172` `get_task`；`api/events.py` |
| A9 | 导出 | `features/compose/ExportMenu.tsx:17,35` → `ComposeToolbar.tsx:175-188` → `api/exports.ts:17-24` | `api/exports.py:239-255` `export_draft` → `_export_from_score`（`:187-195`）/`_export_song_audio`（`:198-216`） |

### 2.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P0** | `frontend/src/features/library/SynthesizeDialog.tsx:190-201` + `frontend/src/features/compose/ComposeToolbar.tsx:134-137` + `contracts/command-protocol.schema.json:273-284` + `workstation/music/draft_registry.py:1170-1180,1220-1245` | **「提交合成」按钮存在，但每一次提交都会被后端以"参数不合法"拒绝——旅程 A 的终点是死胡同。** 对话框无条件多送 3 个契约外字段（`engine`、`voice_ref_id`、`reference_audio_path`），而 `args_submit_draft` 声明了 `additionalProperties: false`，`execute_command` 第 2 步按该 schema 校验 → 必然 `COMMAND_ARGS_INVALID`；**即使**校解放开，`_SUBMIT_PARAM_KEYS` 白名单也不含这 3 个键，会被静默丢弃（引擎与音色选择形同虚设）。 | `SynthesizeDialog.tsx:191-200`：`onSubmit({ engine: effectiveEngineId, svc_model, speaker_id, transpose, vocal_gain, accompaniment_gain, voice_ref_id, reference_audio_path })`；`ComposeToolbar.tsx:134-137`：`commands.dispatch('submit_draft', params)`；`api/drafts.ts:35`：`args: { draft_id: draftId, ...args }`（无字段过滤）；`command-protocol.schema.json:276-284` 只允许 5 键 + `additionalProperties:false`；`draft_registry.py:1171-1180` 直接 `validator.iter_errors(args)` → 返回 `COMMAND_ARGS_INVALID`；`draft_registry.py:1222-1224` 白名单只有 `svc_model/speaker_id/transpose/vocal_gain/accompaniment_gain`。对照组：`api/music.py:64-82` 的 `SynthesizeRequest` **本来就支持** `svc_engine/voice_ref_id/reference_audio_path`，说明"能力有、通道错"。 | 二选一（推荐②）：① 把 3 个键补进 `args_submit_draft` 与 `_SUBMIT_PARAM_KEYS`，并让 `song_pipeline.submit` 透传；② 作曲页改走 `POST /api/music/synthesize`（已支持全部字段），`submit_draft` 仅保留"按默认参数提交"。同时补一条"真实后端"契约测试（当前 Mock 会放过，见 2.3）。 |
| **P0** | `frontend/src/api/exports.ts:17-24` + `frontend/src/features/compose/ComposeToolbar.tsx:175-188` + `workstation/api/exports.py:239-255,169-195` | **「导出」菜单点了必有提示、但拿不到文件（MIDI/MusicXML），或必然 400（WAV）。** 前端把响应当 JSON（`ExportResult.download_url/audio_url`），后端返回的是二进制 `Response`（`Content-Disposition` 下载流）；`http.post` 解析失败后回落为字符串，于是 `result.download_url` 恒为 `undefined` → 不触发任何下载，却仍 `notify('success', '导出已开始')`。WAV/MP3 分支要求 `song_id`，前端从不传 → 后端直接 400。 | `exports.ts:17-24` 声明 `Promise<ExportResult>` 并读 `download_url`；`exports.py:239-255` `export_draft` 对 midi/musicxml 返回 `_export_from_score(...)`（`:187-195` → `_file_response`，`:169-185` 构造下载流）；`:249-254` 对 wav/mp3 无 `song_id` 直接 `HTTPException(400, "草稿不含音频…需要提供 song_id")`；`ComposeToolbar.tsx:180-182` `if (url && ...) window.open(...)` 之后**无条件** `notify('success', t('compose.exportDone'))`；`i18n/zh-CN.ts:117` `'compose.exportDone': '导出已开始'`。 | 前端改 `fetch` 取 `blob` + `URL.createObjectURL` 触发下载（并按 `Content-Disposition` 取文件名）；WAV 分支改为「先要求选一条已完成歌曲」或落到时间线混音导出；**成功提示必须在拿到 blob 之后**，否则抛错走 `exportFailed`。（"无 URL 仍提示成功"这一表层问题已列入 `05_frontend_compose.md:46`，但根因是二进制/JSON 契约不一致，故此处定为 P0。） |
| **P1** | `frontend/src/api/exports.ts:32-34` + `workstation/api/protocol_status.py:145-176` | **MP3 导出按钮永远不会出现**：`mp3Available` 读 `status.audio.mp3`，而 `/api/settings/status` 的响应里根本没有 `audio` 字段（只有 `server/external_paths/features`）。即便本机 ffmpeg 就绪，UI 也永远只显示 WAV/MIDI/MusicXML。 | `exports.ts:32-34` `Boolean(status?.audio?.mp3)`；`protocol_status.py:158-176` 返回体无 `audio` 键；`ffmpeg_available()` 在 `exports.py:105-115` 存在但未暴露到状态接口；`ExportMenu.tsx:35` 据此拼格式列表。 | 在 `/api/settings/status` 增加 `audio: {mp3: ffmpeg_available()[0], ffmpeg_path}`；或在 `exports.py` 新增 `GET /api/music/export/capabilities`，前端改读该接口。 |
| **P1** | `frontend/src/stores/taskStore.ts:55-119` + `frontend/src/features/library/TaskCenter.tsx:99-100` + `i18n/zh-CN.ts:253-254` | **刷新页面后任务中心变空态，正在跑的合成任务"消失"**：`tasks/watched` 全是内存态（无 persist），也没有"从后端拉取我的任务"的入口；用户 F5 后看到"暂无任务 / 提交歌曲合成后，任务会在这里显示进度"，而后台任务仍在跑。 | `taskStore.ts:55-59` 初始 `tasks:{}`、`watched:[]`；`TaskCenter.tsx:251-262` 只读 store；空态文案 `zh-CN.ts:253-254`；`api/music.ts` 已有 `list()`（`GET /api/music/songs`）但 TaskCenter 未使用。 | 任务中心挂载时用 `musicApi.songs()` 回填 `tasks` 并对 `status in (pending,running)` 自动 `watchTask`；空态文案区分"本次会话无任务"与"服务端无任务"。 |
| **P2** | `frontend/src/features/compose/ComposeToolbar.tsx:139-146` | 提交成功后把任务塞进 `taskStore`，键取 `result.result?.song_id ?? result.result?.task_id`，而 `upsertTask` 用的是 `task.song_id`（`taskStore.ts:60-61`）；若后端只回 `task_id`，会出现 `song_id=undefined` 的脏条目（提交目前是 P0 失败，故**待验证**）。 | `ComposeToolbar.tsx:139-146`；`taskStore.ts:60-61`。 | 显式构造 `TaskInfo`（`song_id` 必填），或直接 `watchTask(songId)` 让轮询回填真值。 |
| **P2** | `frontend/src/features/compose/music/playback.ts:230-245` + `app/panels/TracksPanel.tsx` | 试听是**单一 PolySynth**，完全忽略轨道 `volume/pan/solo/mute`：用户在轨道面板调完音量，试听听不出任何变化（易误判"命令没生效"）。（与 `05_frontend_compose.md:48` 同源） | `playback.ts:230-234` `new Tone.PolySynth(...).toDestination()`；`playback.ts:237-245` 只用 `frequency/beats`。 | 按 `trackId` 建 `Volume/Panner` 链（`buildPlaybackPlan` 已带 `trackId`）。 |
| **P3** | `frontend/src/features/compose/InspectorEditor.tsx:108-111` + `InspectorPanel.tsx:82-86` | 「删除最后一个旋律音符」的守卫在两处实现不一致：工具栏有前置提示，检查器直接下发 `delete_note` 得到错误码文案。（`05_frontend_compose.md:41`） | `InspectorPanel.tsx:83-86` 有守卫（修补过），`InspectorEditor.tsx:108-111` 无。 | 守卫下沉到 `buildDeleteNoteCommand`。 |

### 2.3 失败路径评估（A）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 后端未启动 | 命令层 `resolveHttpError` → toast「命令执行失败」+ 具体网络错误；`ScorePanel` 保留上次快照 | 不卡死 | 良好 |
| 无草稿时编辑 | `useComposerCommands.ts:48-54` → 「请先新建或载入草稿」 | 不卡死 | 良好 |
| 歌谱非法（如旋律清空） | `SCORE_VALIDATION_FAILED` → 「歌谱校验失败（…）」 | 不卡死 | 良好 |
| **提交合成** | toast「命令执行失败（命令参数不合法）」+ 对话框**保持打开**、按钮恢复可点 | **误导 + 死胡同**：用户完全无法通过重试或改参数绕过，也看不出是哪个字段错 | **P0，必须修** |
| 版本冲突 | `useComposerCommands.ts:86-93` → 409 时弹冲突弹窗 | 不卡死 | 良好（但 `onDiscard` 无实际动作，见 05:57） |
| **导出** | 弹出的 toast 是**绿色"导出已开始"**，但浏览器无任何下载；WAV 则是红色「导出失败（草稿不含音频…需要提供 song_id）」 | **严重误导**：用户会以为文件已在下载 | **P0，必须修** |

> 空态/加载态/错误态：草稿库、谱面、检查器、任务中心**三态齐全**；唯一缺的是"任务中心没有服务端任务回填"（P1）。

---

## 三、旅程 B：导入 MusicXML → 编辑 → 保存 → 刷新恢复（含未保存保护）

### 3.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| B1 | 导入 MusicXML（乐器图标按钮） | `features/compose/DraftLibrary.tsx:213-224` `handleImport` → `api/music.ts` `importMusicXml` → `draftsApi.create(score)`（`api/drafts.ts:11-13`）→ `DraftLibrary.tsx:177-185` `applyResult` | `api/music.py:104-133` `import_musicxml`（`UploadFile`）→ `musicxml` 解析；`api/music.py:311-314` 建草稿 |
| B2 | 编辑（音符/和弦/轨道/歌词/音量） | 全部走 `useComposerCommands.run()` → `api/drafts.ts:27-42` | `api/music.py:362` → `draft_registry.execute_command` → `_persist(state)`（`draft_registry.py:310`，每条命令落盘） |
| B3 | "保存" | **不存在显式保存按钮**；`i18n/zh-CN.ts` 全表无"保存"字样，`compose.toolbarHint`（`:176`）只讲快捷键 | 每条成功命令即持久化（`draft_registry.py:898,929,952,1001` 等 `_persist` 调用点） |
| B4 | 刷新/重开恢复 | `app/AppShell` 内 `features/compose/useRestoreLastDraft.ts:24-51` → `readLastDraftId()`（`features/compose/lastDraft.ts`）→ `draftsApi.get`（`api/drafts.ts:19-21`）→ `setDraft` | `api/music.py:336-347` `get_draft_endpoint` → `draft_registry.get_draft` |
| B5 | 载入/删除草稿 | `DraftLibrary.tsx:187-211` | `api/music.py:336-347` / `:350-359` |
| B6 | 启动清扫（用户不可见） | — | `main.py:41-60` `lifespan` → `:53` `draft_registry.sweep_expired_drafts_from_config()` → `draft_registry.py:1311-1333` |

### 3.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1** | `workstation/music/draft_registry.py:73,1311-1333` + `workstation/main.py:53` + `frontend/src/features/compose/useRestoreLastDraft.ts:47-49` | **草稿静默 7 天自动删除，用户零感知**：`draft_ttl_days` 默认 7，启动时按 `updated_at` 清扫**并删目录**；恢复时命中 404 → `catch { forgetLastDraftId() }`，既不提示也不告知"已被清理"。用户"上周的项目"会在某次启动后无声消失。 | `draft_registry.py:73` `"draft_ttl_days": 7`；`:1319-1333` 遍历 `_REGISTRY` 超期项 `delete_draft(draft_id)`；`main.py:53` 启动即调用；`useRestoreLastDraft.ts:47-49` 静默 `forgetLastDraftId()`；对照 `i18n/zh-CN.ts:232` 已有「草稿不存在（可能已被清理）」文案但恢复路径没用它。 | ① 清扫前先 `logger` + 在 UI 首屏给"已清理 N 个超期草稿"提示；② 默认 TTL 改 0 或提到 90 天，且清扫只对"空白/未命名"草稿生效；③ 恢复失败时 `notify('warning', '草稿已被自动清理')`。 |
| **P2** | `frontend/src/features/compose/DraftLibrary.tsx:199-211` | **删除草稿无二次确认、无回收站**（与 `05_frontend_compose.md:37` 同源）。 | `DraftLibrary.tsx:151` 点垃圾桶立即 `onDelete`。 | 复用 `TracksPanel` 的确认弹窗模式。 |
| **P2** | `frontend/src/features/compose/ComposeToolbar.tsx`（工具栏） + `i18n/zh-CN.ts:176` | **"编辑即保存"这一关键心智模型用户无从得知**：没有任何"已保存/自动保存"指示，`toolbarHint` 只讲快捷键；习惯 Ctrl+S 的用户会以为没保存（Ctrl+S 也未绑定）。 | `zh-CN.ts:176` `'compose.toolbarHint': 'Space 播放/暂停 · Esc 取消选择 …'`；无 `saved` / `autosave` 文案。 | 工具栏加"已自动保存 · 2 秒前"轻提示；补 Ctrl+S 快捷键（no-op + toast「已自动保存」）。 |
| **P3** | `frontend/src/features/compose/DraftLibrary.tsx:213-224` | 导入 MusicXML 是"新建草稿"而非"覆盖当前"，但 UI 没有说明；导入成功后当前草稿被切走，用户若不注意会以为"改的是原草稿"。 | `handleImport` → `draftsApi.create(score)` 建新草稿。 | 导入前/后 toast 明确「已导入为新草稿 <title>」。 |
| 待验证 | `workstation/api/music.py:104-133` | `.mxl`（压缩包）与非法 XML 的失败文案是否可读（服务端 400 detail 是否透传到前端 toast）——需实测一份坏文件。 | `handleImport` catch → `notify('error', t('compose.importFailed'), errorMessage(error))`，`errorMessage` 取 `ApiError.message`（=detail）。 | — |

### 3.3 失败路径评估（B）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 导入非法文件 | 红字 toast「导入失败：<服务端 detail>」 | 不卡死 | 良好 |
| 编辑时后端不可达 | toast + `composerStore.error`，快照保留 | 不卡死 | 良好 |
| 刷新时草稿已被清扫 | **完全静默**，进入空工作区 + 无任何提示 | **误导（数据丢失无告知）** | P1 |
| 未保存保护 | 不存在"未保存"状态（每条命令已落盘），因此不存在"丢失未保存编辑"；但也因此**没有"放弃修改"能力**（无法回退到上次打开时的状态，只能靠 undo 栈，且 undo 栈随刷新丢失） | 不卡死 | 设计取舍，需在 README/UI 说明 |

> B 的"未保存保护"实际形态与用户预期不同：**编辑即提交**，所以风险不在"忘记保存"，而在"以为能反悔却已不可逆落盘 + 7 天后自动消失"。

---

## 四、旅程 C：音色库 —— 上传参考音频 → 分析 → 试听 → 在合成中选用

### 4.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| C1 | 选文件并创建音色卡（=上传 + 分析，一步完成） | `pages/VoiceLibraryPage.tsx:264-280` `createMutation` → `voiceRefsApi.create`（`api/voiceRefs.ts`） | `api/voice_refs.py:99-144` `create_voice_ref` → `services/voice_refs/store.py:329+` `create_card`（内含 `analyze`：音域/质量分/切片 `preview.wav`） |
| C2 | 列表展示（音域、品质分、标签） | `VoiceLibraryPage.tsx:31-45,199` ← `useVoiceRefsQuery` → `api/voiceRefs.ts` list | `api/voice_refs.py:89-98` `list_voice_refs` → `store.list_summaries`（含 `tags/pitch/quality/engines`） |
| C3 | 试听 | `VoiceLibraryPage.tsx:199` `src={voiceRefsApi.previewUrl(card.id)}` → `<audio>` | `api/voice_refs.py:199-212` `preview_voice_ref`（`preview.wav` 缺失时回落 `ref.wav`） |
| C4 | A/B 对比试听 | `VoiceLibraryPage.tsx:374-560` `VoiceRefAbPanel` → `voiceRefsApi.abTest` → `abFileUrl()`（`:362-367`）+ `<audio>`（`:536-544`） | `api/voice_refs.py:229-...` `ab_test` → `services/voice_refs/abtest.py:180-230` |
| C5 | 在合成中选用（作曲页） | `features/library/SynthesizeDialog.tsx:9-11,198-199`（`VoiceRefSelect` → `voice_ref_id`） | 见 A 的 P0 → `args_submit_draft` 拒收 |
| C6 | 在翻唱中选用 | `pages/CoverPage.tsx:99-116`（`svcApi.infer` 带 `voice_ref_id`） | `api/svc.py:167-175` → `_build_request`（`:76-85`）→ 引擎实现 → `audio_url` |

### 4.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P0** | 同 A#P0（`SynthesizeDialog.tsx:191-200` + `command-protocol.schema.json:276-284`） | **"在合成中选用"在作曲页是死跳**：音色卡选好了、按钮也亮着，提交后必然参数失败。用户会归因于"音色卡不可用"。 | 见 2.2 第一条。 | 同 A#P0。修完后此跳自动闭环。 |
| **P1** | `workstation/services/voice_refs/abtest.py:205` + `frontend/src/pages/VoiceLibraryPage.tsx:362-367,526-544` | **A/B 对比结果"只能看路径，不能播放"**：后端把 `files.A/B` 写成**绝对本地路径**（`C:\...\A.wav`），前端 `abFileUrl` 只接受 `http(s)://` 与 `/` 开头，返回 `null` → 不渲染 `<audio>`，页面上只剩一段等宽路径文字。用户做完 A/B 却听不到任何声音。 | `abtest.py:203-205` `destination = job_dir / f"{label}.wav"; files[label] = str(destination)`；`VoiceLibraryPage.tsx:364-366` `if (/^https?:\/\//.test(value)) return value; if (value.startsWith('/')) return value; return null`；`:536-544` `url ? <audio/> : null`。 | 后端改为返回可服务 URL（新增 `/api/voice-refs/{id}/ab/{job}/A.wav`，或复制进 `/api/audio-files/` 受控目录），前端保持 URL 校验；补一条"files[].url 必须以 / 开头"的契约测试。 |
| **P2** | `frontend/src/components/svc/VoiceRefSelect.tsx:84-88` | 选用音色卡时**不提示引擎适配性**：卡里已有 `engines` 字段（`store.py` 摘要含 `engines`），下拉却只显示名字 + 品质分；用户可能拿 A 引擎训练的卡去配 B 引擎，结果音色不符预期。 | `VoiceRefSelect.tsx:84-88` 仅渲染 `card.name` 与 `card.quality.score`；`engines` 未被读取。 | 下拉按当前引擎过滤/置灰不匹配项，或加"该卡由 X 引擎训练"副标题。 |
| **P2** | `frontend/src/pages/VoiceLibraryPage.tsx:374-560` | A/B 评分提交后**不回刷音色卡摘要**：`_apply_ratings` 会写回卡片的评分，但前端只展示 `job.ratings`，不 `invalidateQueries(voiceRefs)`，列表里的品质分与后端真源分叉，直到手动刷新。 | `VoiceRefAbPanel` 无 `queryClient.invalidateQueries`（`:374+` 内未见）；后端 `abtest` 有 `_apply_ratings` 写入。 | 评分成功后 `invalidateQueries(queryKeys.voiceRefs())`。 |
| **P3** | `frontend/src/pages/VoiceLibraryPage.tsx:199` | 试听 `<audio>` 未处理 `onError`：若 `ref.wav` 损坏/被手工删除，播放器静默禁用，用户只看到灰控件。 | `:199` 直接给 `src`，无错误提示。 | 加 `onError` → 行内「试听音频不可用，请重新上传」。 |

### 4.3 失败路径评估（C）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 上传格式/大小不合规 | 前端 `validateAudioFile` 就地红字（`VoiceLibraryPage.tsx:297-308`） | 不卡死 | 良好 |
| 分析失败（后端异常） | `createMutation.onError` → 面板内红字 + toast | 不卡死 | 良好（`create_card` 失败会回滚目录，**待验证**是否留半成品卡） |
| 卡不存在（已删） | 试听 404 → `<audio>` 静默失效（P3） | 轻微误导 | P3 |
| A/B 引擎未就绪 | 后端 502 透传「<engine> 推理失败: …」 | 不卡死 | 良好 |
| A/B 成功 | **听不到**（P1） | 误导 | P1 |

---

## 五、旅程 D：翻唱（cover）—— 上传歌曲 → 分离 → 音域分析 → 提交 → 进度 → 成品

### 5.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| D1 | 上传源音频 | `pages/CoverPage.tsx:164-170` → `components/audio/AudioUploader.tsx` → `api/audio.ts` `upload` | `api/audio_uploads.py`（`POST /api/audio-uploads`）→ 落 `data/input` |
| D2 | 分离（**没有独立按钮**，隐含在分析内） | 仅显示分离就绪徽标 `CoverPage.tsx:157-161` | `api/cover.py:144-177` `analyze` → `separation_used` 标记 |
| D3 | 音域分析 | `CoverPage.tsx:84-97,192-203` `analyzeMutation` → `api/cover.ts` `analyze` | `api/cover.py:144-177`（返回音域/推荐升降/`separation_used`） |
| D4 | 提交（变声推理） | `CoverPage.tsx:99-116,408-417` `inferMutation` → `api/svc.ts:47-49`（`timeoutMs: 300_000`） | `api/svc.py:167-175` `infer` → `registry` → `services/svc/{sovits,seedvc,yingmusic}.py` |
| D5 | 进度 | **无任务/无进度**，只有按钮 `loading` + 文案「推理中…」 | 同步阻塞于单请求 |
| D6 | 成品 | `CoverPage.tsx:442-456` `<WaveformPlayer src={inferResult.audio_url}/>` | `audio_url = /api/audio-files/svc-results/<name>.wav`（`svc/sovits.py:184`、`seedvc.py:622`、`yingmusic.py:629`） |

### 5.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1** | `frontend/src/api/svc.ts:48` + `frontend/src/pages/CoverPage.tsx:99-116,408-417` | **"进度"这一段旅程实际不存在**：推理是**单次同步请求**，UI 只有 spinner；`seedvc/yingmusic/sovits` 在真实 GPU 上很可能超过用户耐心，**300s 前端超时后请求被 abort**，但服务端子进程仍在跑——用户看到「请求超时」，重试会再起一份推理，日志与显存被叠加占用。**无取消**入口。 | `svc.ts:48` `timeoutMs: 300_000`；`CoverPage.tsx:410-416` 仅 `loading={inferMutation.isPending}`；`api/svc.py:167-175` 为单 `await` 同步返回（无 task_id）。 | 与合唱一致改为"提交任务 + task_id + 进度轮询"（`duet_pipeline` 已有现成范式）；或至少：超时文案改为"仍在后台执行，请稍后在诊断/音频目录查看"，并提供取消按钮（后端 `terminate` 子进程，`install_manager.py` 已有 kill 范式）。 |
| **P2** | `frontend/src/pages/CoverPage.tsx:418-456` | **结果不可追溯**：成品只渲染在本页 state（`inferMutation.data`），切页/刷新即丢失；没有"最近翻唱"列表，也没有写入歌曲库，用户回不去刚做出的成品（只能靠文件路径）。 | `CoverPage.tsx:442-456` 直接读 mutation data；`/api/audio-files/svc-results` 有文件但无列表入口（`audio-files/{category}` 接口存在，前端未接）。 | 结果卡片加"保存到音频库/歌曲库"；或页面挂载时列 `svc-results` 最近 N 条。 |
| **P2** | `frontend/src/pages/CoverPage.tsx:120-133` | 分离未就绪时**只是禁用提交 + 一行提示**；用户不清楚"分离"是分析时自动做的、也不清楚缺哪个依赖（demucs/audiosep）。 | `CoverPage.tsx:159` 徽标文案「分离已就绪/未就绪」；`cover.py:76-143` `status` 有 `hint` 但页面只用了 `separation_ready`。 | 把 `status.hint` 原样展示，或链到模型页安装入口。 |
| **P3** | `frontend/src/pages/CoverPage.tsx:447-453` | 结果区把 `/api/audio-files/...` 相对路径**原文**打印出来（`break-all` 等宽），普通用户读不出意义；`TaskCenter` 同位置用的是可点链接（`TaskCenter.tsx:187-197`）——两处风格不一致。 | `CoverPage.tsx:452-454`；对照 `TaskCenter.tsx:187-197` `apiUrl(...)` + `ExternalLink`。 | 改为"在文件夹中打开/下载"的可点链接。 |

### 5.3 失败路径评估（D）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 未上传就点分析/提交 | 按钮 `disabled` + `title` 提示「请先上传源音频」 | 不卡死 | 良好 |
| 引擎未就绪 | 提交禁用 + 提示（`CoverPage.tsx:122-133`） | 不卡死 | 良好 |
| 零样本但没选音色 | 提交禁用 + 「零样本引擎需要选择音色卡或上传参考音频」 | 不卡死 | 良好 |
| 分析失败 | 面板内红框 + `analysisFailed: detail` | 不卡死 | 良好 |
| **推理超时 / 很长** | spinner 持续，300s 后「请求超时」；**服务端仍在跑** | 误导 + 资源泄漏 | P1 |
| 推理失败 | 红框「变声失败: <engine 报错>」 | 不卡死 | 良好 |

---

## 六、旅程 E：合唱（duet）—— 创建任务 → 轮询进度 → 结果

### 6.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| E1 | 上传 | `pages/DuetPage.tsx:140-146` → `AudioUploader` → `api/audio.ts` | `api/audio_uploads.py` |
| E2 | 配置（双引擎/双模型或双音色卡、升降、增益、分离查询词） | `DuetPage.tsx:148-360` | — |
| E3 | 创建任务 | `DuetPage.tsx:76-107` → `api/duet.ts:14-16` `POST /api/cover/duet` | `api/duet.py:84-95` → `services/duet_pipeline.py` `create_duet_task`（stage: separate→split→analyze→svc_a→svc_b→mix，`duet_pipeline.py:73-83`） |
| E4 | 轮询进度 | `DuetPage.tsx:109-118`（`refetchInterval` 2s，`completed/failed` 停止）→ `api/duet.ts:18-20` | `api/duet.py:96-104` `get_duet_task_status` → `duet_pipeline.get_duet_task` |
| E5 | 结果 | `components/duet/DuetTaskProgress.tsx`（阶段条 / 升降来源 / 成品 `WaveformPlayer`） | `duet_pipeline.py:360` `audio_url = /api/audio-files/duet/<task_id>/final.wav` |

### 6.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1** | `workstation/services/duet_pipeline.py:100-106` + `frontend/src/pages/DuetPage.tsx:109-118,364-374` | **任务只存在进程内存，重启即永久丢失；且前端在 404 后仍每 2s 无限轮询。** 后端 `_duet_tasks` 是模块级 dict（无落盘），服务重启/崩溃后 `GET /duet/{id}` 变 404；前端 `refetchInterval` 在 `data === undefined` 时**恒定返回 2000**，error 状态下依旧持续重试（React Query 的错误重试用完仍按 interval 拉），页面顶部一直显示「任务信息不可得」却在后台狂刷请求。 | `duet_pipeline.py:104` `_duet_tasks: dict[str, dict] = {}`；`DuetPage.tsx:113-117` `if (!data) return 2_000; … return status 终态 ? false : 2_000`；`:368-372` `taskQuery.isError` → 「任务信息不可得」。 | ① 任务元数据落盘（参考 `song_pipeline._write_metadata`）；② `refetchInterval` 改为 `(q) => q.state.status === 'error' ? false : (终态 ? false : 2000)`，错误态改为"手动重试"（`onRetry` 已有）。 |
| **P2** | `frontend/src/pages/DuetPage.tsx:101-102` | 创建成功只 toast 一次（含 task_id），**任务 ID 不落 URL/不落本地**：刷新后无法回到该任务（即使后端还活着）。 | `:101-102` `setTaskId(response.task_id); notify('success', ..., response.task_id)`；无 `history.replaceState` / localStorage。 | task_id 写进 `?task=` 查询参数，挂载时读回并继续轮询。 |
| **P2** | `frontend/src/pages/DuetPage.tsx:76-107` + `workstation/api/duet.py:84-110` | **提交后不能取消**：分离 + 双路 SVC + 混音在真实显卡上可能数分钟，页面只有"等"，`_duet_bg_tasks`（`duet_pipeline.py:106`）持有后台任务但**没有任何取消路由**；用户想换参数只能重开一页再提交，旧任务继续烧 GPU。 | `duet.py` 仅 `POST /duet`、`GET /duet/{id}`、`GET /duet`；`duet_pipeline.py:106` `_duet_bg_tasks: dict[str, asyncio.Task]` 无对外 `cancel`。 | 新增 `POST /api/cover/duet/{id}/cancel`（`task.cancel()` + 状态置 `cancelled`），前端进度卡加「取消」。 |
| **P3** | `frontend/src/components/duet/DuetTaskProgress.tsx:120-140` + `i18n/zh-CN.ts` | 阶段标签已 i18n，但 `task.stage` 原始值在别处（`TaskCenter.tsx:162` `{t('task.stage')}: {task.stage}`）直接打印英文 token（`svc`/`mix`），风格不统一。 | `TaskCenter.tsx:162`。 | 复用 `duet.stage.*` / `compose.step.*` 映射。 |

### 6.3 失败路径评估（E）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 分离依赖未就绪 | 提交禁用 + 引导（`DuetPage.tsx:127-128` 后端 `hint`） | 不卡死 | 良好 |
| 零样本缺音色 | 提交禁用 + 提示 | 不卡死 | 良好 |
| 任务执行失败 | 卡片 status=failed + `task.error` 原文 + 各阶段红标 | 不卡死 | 良好 |
| **服务重启/任务丢失** | 「任务信息不可得」+ 重试按钮，但**每 2s 自动重试不停** | 误导（像"卡住了"）+ 请求噪音 | P1 |
| 轮询过早停止 | 只有 `completed/failed` 才停（`DuetPage.tsx:116`）——后端状态机正是这两值 + running/pending，**不会早停** | — | 正确 |

---

## 七、旅程 F：模型页 —— 查看引擎 → 在线安装 → 安装进度 → 就绪状态切换（含失败/取消）

### 7.1 调用链清单

| # | 用户动作 | 前端 | 后端 |
|---|---|---|---|
| F1 | 查看三引擎状态 | `pages/ModelsPage.tsx:240-267`（`SvcEngineCard`）← `useSvcEnginesQuery` → `api/svc.ts:15-17` | `api/svc.py:110-119` `list_svc_engines` → `services/svc/registry.py`（`ready/reasons/install_hint/sdk_version`） |
| F2 | 点「安装」 | `ModelsPage.tsx:155-170`（`InstallControls`）→ `useInstallEngineMutation`（`api/queries.ts:113-121`）→ `api/svc.ts:32-37` | `api/svc.py:131-155` → `install_manager.start`（`:162-200`） |
| F3 | 安装进度 | `api/queries.ts:100-110`（`running` 时 1s 轮询）→ `ModelsPage.tsx:205-232`（`extractInstallSteps`，`features/svc/install.ts:26-38`） | `api/svc.py:157-165` → `install_manager.status`（`:145-160`，`events/log_tail/exit_code`） |
| F4 | 就绪切换 | `ModelsPage.tsx:137-145`（`succeeded` 时 `invalidateQueries(svcEngines/svcEngineModels/svcModels)`）→ 卡片徽标 `:240-262` | 重新 `GET /engines` 读 manifest 判 ready |
| F5 | 失败展示 | `ModelsPage.tsx:187-209`（`installFailed` + `error` + `exit_code` + 步骤级 failed） | `install_manager` 写 `STATUS_FAILED` + `error/exit_code` |
| F6 | 取消 | **不存在**（按钮 `running` 时 `disabled`，无 abort/stop 入口） | `api/svc.py` 无 DELETE/POST cancel；`install_manager` 只有进程内 `shutdown()`（`:280-311`） |

### 7.2 问题清单

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P2（功能缺口）** | `workstation/api/svc.py:131-165` + `frontend/src/pages/ModelsPage.tsx:158-170` | **安装不能取消**。一次 `git clone` + 权重下载可能几十分钟；用户唯一"取消"手段是杀后端进程，且 `running` 期间按钮 `disabled`，连"再点一次"都没有反馈。任务书要求覆盖"失败/取消"，取消这一支**在当前实现里不存在**。 | `ModelsPage.tsx:163` `disabled={running}`；`svc.py` 仅 `POST /install`、`GET /install` 两个路由（`:131`、`:157`）；`install_manager.py:280-311` 的 `shutdown` 仅在 lifespan 关闭时调用。 | 新增 `POST /api/svc/engines/{id}/install/cancel`（复用 `_terminate()`），前端 running 时把按钮换成「取消安装」，并区分 `cancelled` 状态文案。 |
| **P2** | `workstation/services/svc/install_manager.py:139` + `api/queries.ts:105-108` | **安装状态是进程内存态，重启后归零**：安装到 80% 重启服务，UI 显示 `idle`（"安装"按钮），但磁盘上残留半成品；同一时刻另一标签页也不会自动发现任务（非 running 时不轮询）。 | `install_manager.py:139` `self._tasks: dict[str, InstallTask] = {}`；`queries.ts:105-108` 仅 `running` 轮询。 | 任务状态 + 日志落盘（`data/svc_install/<engine>.json`），启动时回读并把残留 running 标为 `interrupted`。 |
| **P3** | `frontend/src/pages/ModelsPage.tsx:205` + `i18n/zh-CN.ts` | 失败时 `t('models.installExitCode', {code: task.exit_code})` 在 `exit_code` 为 `null`（如 spawn 失败、被 kill）时展示「退出码: null」。 | `ModelsPage.tsx:203-206`；`install_manager.py:155` `exit_code: None` 为空态默认值。 | 仅当 `typeof exit_code === 'number'` 才渲染该行。 |
| **P3** | `frontend/src/pages/ModelsPage.tsx:240-267` | 就绪徽标出现两次（卡片头 `data-testid=models-ready-*` + `InstallControls` 内又一份 success 行），空间浪费且两处判据不同（`engine.ready` vs `task.status==='succeeded'`），可同时出现「未就绪」+「安装完成」的刺眼组合（安装成功但 SDK 导入失败时）。 | `ModelsPage.tsx:171-179`（succeeded 绿标）与 `:250-262`（ready 徽标）。 | 统一为"安装完成 ≠ 就绪"，合并到一个状态胶囊（`未安装 / 安装中 / 已安装但未就绪(reasons) / 就绪`）。 |

### 7.3 失败路径评估（F）

| 失败场景 | 用户看到什么 | 是否卡死/误导 | 评价 |
|---|---|---|---|
| 内置引擎 / 未知引擎 | 不渲染安装控件（`isInstallableEngine`，`install.ts:21-23`） | 不卡死 | 良好 |
| 安装失败 | 红字「安装失败: <error>」+ 退出码 + 步骤级红标 | 不卡死 | 良好 |
| 安装启动请求失败 | `installMutation.isError` → 「安装失败: <detail>」 | 不卡死 | 良好 |
| 安装成功但不可用 | 绿「安装完成」+ 黄「未就绪」+ `reasons` 列表 + `install_hint` 复制按钮 | 提示充分但视觉矛盾 | P3 |
| **想中途放弃** | **无入口** | 被迫等待或杀进程 | P2 |
| 轮询终止 | `succeeded/failed/idle` 即停（`queries.ts:105-108`）——后端状态机正是这三值 + `running`，**不会永不停止** | — | 正确 |

---

## 八、全仓共性问题汇总

### 8.1 API 客户端路径 vs 后端路由前缀

**结论：全部一致，无前缀错配。**

逐条核对 `workstation/main.py:118-146` 的挂载前缀与前端硬编码：

| 前端 | 后端挂载 |
|---|---|
| `/api/music/*`（`api/drafts.ts`、`api/music.ts`、`api/exports.ts`） | `main.py:123` `prefix="/api/music"`；导出 `main.py:134` `prefix="/api/music"` |
| `/api/svc/*`（`api/svc.ts`） | `main.py:120` |
| `/api/cover/*`（`api/cover.ts`）、`/api/cover/duet*`（`api/duet.ts:11-19`） | `main.py:128` + `main.py:129`（`prefix="/api/cover"`） |
| `/api/voice-refs/*` | `main.py:140` |
| `/api/audio-files/*`、`/api/audio-uploads` | `main.py:121-122` |
| `/api/sovits-svc/models`（旧版，`api/svc.ts:57-59`） | `main.py:118` |

> 唯一"路径没错但响应契约错"的是**草稿导出**（后端返回二进制，前端按 JSON 解析，见 A#P0）。这类问题路由核对发现不了。

### 8.2 前端类型字段 vs 后端返回字段

| 位置 | 偏差 | 影响 |
|---|---|---|
| `api/exports.ts:17-24` `ExportResult{download_url,audio_url}` vs `exports.py:169-195` 二进制流 | 类型假设错误（后端无此 JSON） | A#P0 导出断链 |
| `exports.ts:32-34` `status.audio.mp3` vs `protocol_status.py:158-176`（无 `audio`） | 字段不存在 | MP3 入口永不出现（P1） |
| `VoiceLibraryPage.tsx:362-367` `abFileUrl` vs `abtest.py:205`（绝对路径） | 值域不符（期望 URL，实际本地路径） | A/B 无法播放（P1） |
| `DuetTask`（`types.ts:300-315`）vs `duet_pipeline` 任务 dict | **一致**（`stages` 为 `Record<string,TaskStepStatus>`，与 `duet_pipeline.py:73-83` 对应） | — |
| `SvcInstallTask` vs `install_manager.status`（`:145-160`） | **一致**（`idle/running/succeeded/failed` + `events/log_tail/exit_code`） | — |
| `SynthesizeParams`（`SynthesizeDialog.tsx:14-23`）vs `args_submit_draft`（schema:273-284） | **前端类型比契约宽 3 个字段** | A#P0 |

### 8.3 轮询终止条件

| 轮询点 | 实现 | 评估 |
|---|---|---|
| 歌曲任务 `taskStore.ts:121-157` | 终态停；**404 停**；出错指数退避（2s→4s→10s 上限） | ✅ 设计良好 |
| 合唱任务 `DuetPage.tsx:113-117` | 终态停；**error 时不停止**（无 data → 恒 2s） | ❌ P1 |
| 安装任务 `queries.ts:105-108` | 非 `running` 即停 | ✅ |
| 时间线混音 `features/timeline/mixdown.ts` | 任务书外，未深入 | — |

### 8.4 三态齐全性（空/加载/错误）

| 页面/面板 | 空态 | 加载态 | 错误态 | 结论 |
|---|---|---|---|---|
| 草稿库 | ✅「暂无草稿」 | ✅ | ✅ toast + 行内 | 齐全 |
| 谱面/检查器 | ✅ 无选中 | ✅ | ✅ 命令错误 | 齐全 |
| 任务中心 | ⚠️ 有文案但**缺服务端回填**（P1） | ✅ | ✅ 卡片内 error | 半齐 |
| 音色库 | ✅ | ✅ | ✅ | 齐全（试听缺 onError，P3） |
| 翻唱 | ✅ | ✅（仅 spinner） | ✅ | 齐全（缺"进行中"进度语义，P1） |
| 合唱 | ✅ | ✅ | ✅ | 齐全 |
| 模型页 | ✅（无安装入口即无态） | ✅ | ✅ | 齐全（缺取消态，P2） |

### 8.5 i18n 文案与实际行为一致性

| 文案 | 实际行为 | 判定 |
|---|---|---|
| `compose.exportDone = 导出已开始`（`zh-CN.ts:117`） | MIDI/MusicXML **不会开始任何下载**；WAV 直接失败 | ❌ 误导（A#P0） |
| `compose.previewHint = 本地合成音仅用于快速试听，合成完成后自动切成品`（`:105`） | 由于提交永远失败，"自动切成品"从未发生 | ❌ 当前不可能兑现（A#P0 的衍生） |
| `task.emptyDesc = 提交歌曲合成后，任务会在这里显示进度`（`:254`） | 刷新后已提交的任务也不显示 | ⚠️ 半误导（A#P1） |
| `compose.submitAccepted = 合成任务已提交`（`:217`） | 同上，不可达 | ⚠️ 死文案 |
| `models.installSucceeded = 安装完成`（`:714`） | 与"已就绪"可同时一绿一黄并存 | ⚠️ 需区分（F#P3） |
| `compose.toolbarHint`（`:176`） | 未说明"编辑自动保存"，用户以为是草稿态 | ⚠️ 缺关键信息（B#P2） |
| `duet.taskMissing = 任务信息不可得`（`:504`） | 准确，但页面同时持续自动重试 | ⚠️ 与行为不配套（E#P1） |

### 8.6 Mock 层掩盖真实缺陷（结构性）

- `frontend/src/api/mock/handler.ts:314-430` 的 `mockCommandResult` **不做任何 args schema 校验**：`submit_draft` 收到 `engine/voice_ref_id/...` 直接返回 `success:true` 并 `seedTask`（`:411-423`）。因此 A#P0 在 226 个前端单测 + 21 个 E2E 中**全部为绿**。
- Mock 未实现 `POST /api/music/drafts/{id}/export`（`handler.ts` 全表无该路径）→ 导出链路在 Mock 下报 `MOCK_NOT_FOUND`，也没有"真实返回二进制"的等价替身，两个方向都没被验证。
- 与 `10_tests.md:12` 的判断一致：这不是"缺测试"，而是"测试全跑在 Mock 上"。

### 8.7 其他跨旅程问题

1. **长任务一律无进度**：翻唱 `svcApi.infer`（同步）、模型安装（有进度）、合唱（有进度）三种范式并存；建议统一到"task_id + 进度 + 可取消"。
2. **无"最近结果"入口**：翻唱成品、音色库 A/B 产物都不落任何列表，只能靠路径找回。
3. **任务/草稿 TTL 与内存态混用**：`draft`（落盘 + 7 天 TTL）、`song`（落盘）、`duet`（内存）、`install`（内存）四种持久化策略，用户可见后果不一致（"歌曲永不丢、合唱重启即丢"）。

---

## 九、P0 / P1 汇总（修复优先级）

| # | 级别 | 旅程 | 一句话 | 主责文件 |
|---|---|---|---|---|
| 1 | **P0** | A、C | 作曲页「提交合成」必然 `COMMAND_ARGS_INVALID`（多送 3 个契约外字段；即便放开也被白名单丢弃） | `frontend/src/features/library/SynthesizeDialog.tsx:191-200`、`contracts/command-protocol.schema.json:276-284`、`workstation/music/draft_registry.py:1220-1245` |
| 2 | **P0** | A | 草稿「导出」MIDI/MusicXML 返回二进制却被当 JSON，无下载却提示「导出已开始」；WAV 缺 `song_id` 必 400 | `frontend/src/api/exports.ts:17-24`、`frontend/src/features/compose/ComposeToolbar.tsx:175-188`、`workstation/api/exports.py:239-255` |
| 3 | P1 | B | 草稿 7 天 TTL 启动静默删除，恢复失败无任何提示 | `workstation/music/draft_registry.py:73,1311-1333`、`workstation/main.py:53`、`frontend/src/features/compose/useRestoreLastDraft.ts:47-49` |
| 4 | P1 | C | 音色库 A/B 结果返回绝对本地路径，前端不渲染播放器 → 听不到 | `workstation/services/voice_refs/abtest.py:205`、`frontend/src/pages/VoiceLibraryPage.tsx:362-367` |
| 5 | P1 | A | MP3 导出入口永不出现（`settings/status` 无 `audio.mp3`） | `frontend/src/api/exports.ts:32-34`、`workstation/api/protocol_status.py:145-176` |
| 6 | P1 | A | 刷新后任务中心为空态，正在跑的任务"消失"（无服务端回填） | `frontend/src/stores/taskStore.ts:55-119`、`frontend/src/features/library/TaskCenter.tsx:99-100` |
| 7 | P1 | D | 翻唱无进度/无取消，300s 前端超时后服务端仍在推理 | `frontend/src/api/svc.ts:48`、`frontend/src/pages/CoverPage.tsx:99-116` |
| 8 | P1 | E | 合唱任务仅内存态（重启即 404）+ 404 后每 2s 无限轮询 | `workstation/services/duet_pipeline.py:104`、`frontend/src/pages/DuetPage.tsx:109-118` |

**建议修复顺序**：#1（一行契约 + 白名单，最高性价比）→ #2 → #3 → #4 → #5 → #7/#8 → #6。

---

## 十、待验证清单（需运行确认）

1. `DraftLibrary` 导入 `.mxl` / 损坏 XML 时，服务端 400 `detail` 是否以可读中文透传到 toast（`workstation/api/music.py:104-133`）。
2. `voice_refs.store.create_card` 在分析阶段失败时是否回滚半成品卡目录（`services/voice_refs/store.py:329+`）。
3. `ComposeToolbar.tsx:139-146` 在 `submit_draft` 修好后，`result.result` 是否含 `song_id`（否则任务中心出现 `song_id=undefined` 条目）。
4. `DuetTaskProgress` 成品区 `downloadName` vs 后端 `final.wav` 的实际保存名（功能是否受影响）。
5. `draft_ttl_days` 清扫是否同时清目录（`delete_draft` 是否递归删 `workspace/music/drafts/<id>`）——影响"数据是否可恢复"的定级。
