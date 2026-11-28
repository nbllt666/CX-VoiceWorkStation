# 13 · 全仓代码质量审查（重复实现 / 死代码 / 架构耦合 / 性能热点）

> 审查范围：`workstation/`（67 个 py，15 566 行）、`frontend/src/`（166 个 ts/tsx，25 054 行）、`desktop/lib` + `desktop/main.js`（约 2 300 行）、`tests/`、`tools/`。
> 排除：`vendor/`、`engines/`（第三方 demucs/AudioSep/Seed-VC 源码）、`tools/ffmpeg/`（C 头文件与文档）、`frontend/dist`（构建产物）、`.trae/`。
> 不在本报告域：功能正确性、安全漏洞、契约字段语义（分别见 01~12 号报告）。若某条已被他域报告指出，本报告只保留与"代码质量"相关的补强视角并在证据列标注。
> 审查方式：AST 静态分析（函数长度 / 参数个数 / 异常处理器 / `Any` 统计）+ 全仓符号引用计数（判定死代码）+ 定点人工确认。**未运行测试，未修改任何源码。**

---

## 一、结论摘要（量化）

| 指标 | 数量 | 说明 |
|------|------|------|
| 死代码（零引用函数/导出/类型） | **18 处** | 后端 3 个模块级函数 + 前端 11 个导出函数 + 4 个未用类型；无孤儿模块（无"整文件无人 import"）；无注释掉的代码块 |
| 重复实现组 | **14 组** | 其中 3 组是"同一规则多份且取值已不一致"（上传白名单、ID 正则、和弦表），属真实漂移风险 |
| 裸 `except:` | **0 处** | 无裸 `except:`；`except Exception/BaseException` **82 处**（56 处带 `noqa: BLE001` 并注明理由） |
| 静默吞异常 | **7 处** | `except ...: pass` 5 处 + `catch → return false/null` 2 处（详见 P2-14） |
| 前端 `any` | **0 处** | `frontend/src` 全量 0 次 `any`、0 次 `@ts-ignore`/`@ts-expect-error`（类型纪律优秀） |
| 后端 `Any` 引用 | **236 处** | 集中 `mcp/server.py`(35)、`svc/seedvc.py`(31)、`protocols/tool_registry.py`(20)；其中 `settings: Any` **27 处**（应可用 `WorkstationSettings`） |
| TODO/FIXME/HACK | **0 处** | 首方代码零遗留标记（护栏良好），但 `noqa` 抑制 **218 处**（E402 119 / BLE001 56 / SLF001 21 / F401 4 / WPS433 2） |
| 超长函数 >80 行 | **17 个** | 最长 `svc/seedvc.py:495 infer` 130 行；>60 行为 38 个 |
| 参数 ≥6 的函数 | **11 个** | 最长 `song_pipeline.py:253 submit` **11 个参数** |
| `console.*` | **1 处** | `StaffScore.tsx:424`（其余全部走 logger / 无输出） |
| 生产包内含 Mock 层 | **是** | 1.85 MB 主 bundle 内确认存在 `mock_audio.wav` 等 Mock 数据字符串 |

**总体判断**：这是一个**纪律很好但"复制粘贴式扩展"痕迹明显**的代码库——零 TODO、零 any、注释密度高、docstring 齐全，说明有强规则约束；但同一件事（上传落盘、原子写 JSON、路径白名单、ID 校验、拍↔秒换算、混音增益、SVC 适配器）在不同层被反复重写，且已出现取值不一致。风险不在"写错"，而在"改一处漏三处"。

**P0：0 项**（未发现直接导致故障或数据损坏的代码质量问题；本域最严重的 3 项定为 P1，均为"阻塞式调用/无界增长/分层倒置"）。

---

## 二、问题清单

### P1（影响可用性、可维护性拐点，建议本迭代内处理）

| # | 严重度 | 位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|----------------|------|------|----------|
| 1 | P1 | `workstation/api/exports.py:225`（`export_song`）、`:240`（`export_draft`） | `async def` 端点内**同步执行** music21 渲染（`:80 render_score_bytes`）与 ffmpeg 子进程（`:141 subprocess.run`）、以及全量临时文件读写。单 worker（AGENTS.md §六强制 `--workers 1`）下，一次 MP3 导出会**冻结整个 API**（含 SSE、health）数秒至数十秒 | 两个端点为 `async def`；被调函数全部为阻塞实现，`grep run_in_threadpool` 未命中 exports.py；对比 `song_pipeline.py:446/454/462/486` 已正确使用 `asyncio.to_thread` —— 同仓内两种口径并存 | 把 `render_score_bytes` / `convert_wav_to_mp3` / WAV 读取包进 `await asyncio.to_thread(...)`；或走 `jobs/queue.py` 有界队列 |
| 2 | P1 | `workstation/api/audio_files.py:146`（`audio_file_peaks`）→ `:60 compute_peaks` | 同上：`async` 端点内同步 `soundfile.read` **整文件解码** + Python 逐桶循环（`:86 for start in range(0, frame_count, bucket)`）。10 min / 44.1 kHz 双声道约 5200 万样本全量载入内存并逐块 `np.max`，事件循环阻塞 + 内存峰值随文件线性增长 | 端点签名 `async def`；`compute_peaks` 内 `import numpy/soundfile` 后直接读取；缓存仅按 mtime 命中，首次必定全量计算 | `await asyncio.to_thread(get_cached_peaks, ...)`；或改用 `soundfile.blocks()` 分块流式降采样，避免全量驻留 |
| 3 | P1 | `workstation/music/draft_registry.py:845 _execute_edit` + `:310 _persist` + `:339 _ok` + `:241 _REGISTRY` | 单条交互命令（如改一个音符）的成本 = `deepcopy(score)`(850) + 应用 + **全谱 jsonschema 校验**(871) + `normalized` 再赋值(880) + undo 栈再存一份整谱深拷贝(884) + **整份 draft.json 重写**(898) + 响应里再 `deepcopy` 一次快照(344)。复杂度对乐谱规模是 O(n)×4~5；且 `_REGISTRY` 无周期淘汰，每草稿常驻最多 `undo_stack_limit=100` 份整谱深拷贝（`:886-887`），`sweep_expired_drafts` 仅在启动时（`:1336`）跑一次 | 上述 6 处均已逐行确认；`_UNDO` 上限常量见 `:74`；`sweep_expired_drafts_from_config` 唯一调用点在 lifespan 启动阶段 | ①`_ok` 复用已计算对象（或返回 diff 而非全谱快照，由契约决定）；②`undo` 改存"逆操作/路径级 diff"而非整谱；③校验只跑"受影响子树 + 轻量整谱不变量"；④落盘改节流/批量（如 200 ms 合并写）；⑤新增定时清扫（非仅启动） |
| 4 | P1 | `workstation/api/voice_refs.py:31`、`workstation/api/audio_uploads.py:32`、`workstation/api/projects.py:49`、`workstation/protocols/tool_registry.py:1407`、`workstation/api/protocol_status.py:35`、`workstation/services/svc/yingmusic.py:209` | 音频扩展名白名单**6 份独立定义且已不一致**：`voice_refs` 允许 `.aac/.opus`，`audio_uploads` 拒绝；`projects` 允许 `.webm/.oga`；`tool_registry` 与 `audio_uploads` 相同但与 `voice_refs` 不同 | 6 处字面量逐条对比（见 §三 组 3）；同一用户上传同一 `.opus` 文件，经音色库端点成功、经翻唱上传端点 400 | 收敛到 `config`（`audio_upload` 段已有 `max_size_mb`）或 `contracts/` 一份枚举，各层只引用；顺带消除 3 份 `_UPLOAD_CHUNK_BYTES = 1024 * 1024` |
| 5 | P1 | `workstation/protocols/tool_registry.py:697`、`:704`、`:1177`、`:1186`、`:1212` | 协议层（`protocols/`）通过**函数内延迟 import 反向依赖 API 层**，并直接调用私有成员：`cxfc_plugin.get_song_pipeline`、`protocol_status.audio_category_dirs`、`api.cover._validate_input_path`（`# noqa: SLF001`）、`api.cover._build_transpose_advice`（`# noqa: SLF001`）。API 层任一私有签名调整即静默破坏 `/call` 工具面 | 4 处 `from workstation.api import ...` 位于函数体内；2 处 `# noqa: SLF001 - 复用冻结白名单口径` 明示越界；`protocols/` 在分层上应只依赖 `services/`/`music/` | 把 `_validate_input_path` / `_build_transpose_advice` / `audio_category_dirs` 上提为 `services/` 的公开函数，API 与协议层同时消费；协议层禁止 import `workstation.api.*`（可用 lint 规则 `flake8-tidy-imports` 固化） |

### P2（结构性欠债，排期治理）

| # | 严重度 | 位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|----------------|------|------|----------|
| 6 | P2 | `workstation/services/svc/seedvc.py` 与 `yingmusic.py` 全文件 | 两个零样本 SVC 适配器**大段复制**：`__init__/_settings_or_default/_options/_engine_dir/_read_manifest/_resolve_python/probe/list_models/_whitelist_roots/_validate_audio/_resolve_reference/_output_dir/_timeout/infer` 一一对应；552 vs 563 非空行中 **152 行逐字节相同**（占 28%，未计仅改类名/错误码的近似行） | PowerShell `Compare-Object -IncludeEqual` 统计：identical lines = 152；方法名对照见 `seedvc.py:231-494` 与 `yingmusic.py:255-526` | 抽 `SvcEngineBase`（模板方法：`_resolve_python/_whitelist_roots/_resolve_reference/_timeout/_write_log/_cleanup` 归基类），子类只保留 `_build_command` + 输出解析 |
| 7 | P2 | `frontend/src/api/http.ts:10` | **静态 import** `./mock/handler`（913 行）+ `api/mock/data.ts`（516 行）→ 生产构建无法 tree-shake，Mock 层整包进入 1.85 MB 主 bundle（运行时才由 `VITE_MOCK=1` 判定） | `dist/assets/index-CxsWAiZB.js` 中命中 `mock_audio.wav` 等 Mock 专有字符串 | 改为 `if (isMockEnabled()) { const { handleMockRequest } = await import('./mock/handler') }`，或 Vite `define` + 独立 mock entry |
| 8 | P2 | `desktop/lib/updater.js:146 normalizeArchivePath` ↔ `desktop/lib/blockmap.js:42 normalizeRelative`；`updater.js:197` ↔ `blockmap.js:57 safeJoin` | 同一"拒绝绝对路径/盘符/`..`"的路径安全规则实现两遍（正则逐字相同，仅异常类不同），越界判定 `startsWith(root + sep)` 也重复 | 两处正则 `^[A-Za-z]:`、`startsWith('/')`、`path.posix.normalize` 完全一致 | 抽 `desktop/lib/safePath.js` 单一实现，两个模块共用；异常类由调用方包装 |
| 9 | P2 | `workstation/services/voice_refs/store.py:263 _load_index` + `:298 list_summaries` | 每次列表请求都在 `_LOCK` 内**全量读取 + JSON 解析 + 重新排序** 整份 `index.json`（无内存缓存、无 mtime 校验）；`_replace_in_index`/`_remove_from_index` 也是读全文→改→写全文（O(n) 每卡操作 → 批量导入 O(n²)） | `list_summaries()` 直接 `return _load_index()`；`_load_index()` 每次 `json.loads(path.read_text())` 并 `_sort_summaries` | 加 `(mtime_ns, size)` 版本号内存缓存；批量导入时一次性 `_write_index`（循环内不做增量写） |
| 10 | P2 | `workstation/music/draft_registry.py:1043` + `:1089` | `list_drafts()` 每次调用先 `hydrate_drafts()`：`os.listdir(root)` + 逐目录 `os.path.isfile` + 已在内存则 continue —— **每次列表请求 N 次 stat 系统调用**，且无"已扫描"负缓存 | `list_drafts` → `hydrate_drafts` → `for entry in entries: isdir/isfile/in _REGISTRY` | 首次水合后置 `_hydrated=True`（配合显式 `reload` 入口/文件监听），或仅在启动 + 新增目录时水合 |
| 11 | P2 | `workstation/music/draft_registry.py:241 _REGISTRY`（无淘汰） | 进程内草稿注册表只增不减：TTL 清扫仅 `sweep_expired_drafts_from_config()`（启动一次，`:1336`）覆盖内存条目；服务长时间运行期间新建的草稿**永不释放**，每个还挂着最多 100 份整谱深拷贝 | `sweep_expired_drafts` 仅被 `sweep_expired_drafts_from_config` 调用；后者仅在 lifespan 启动接线 | 增加周期性清扫（如每小时）+ 空闲草稿 LRU 逐出（保留磁盘、释放内存；`load_draft` 已可重载） |
| 12 | P2 | `frontend/src/features/compose/music/playback.ts:185`、`:249`；`frontend/src/features/timeline/playback.ts:280` | 走带/电平表用 **`setState` 驱动 100 ms / 120 ms 定时器**：`setBeat`(10 Hz) 与 `setLevel`(8.3 Hz) 均落在 context/store 上，触发整棵消费树（Transport 消费者 + 时间线面板）高频重渲染；`AudioTimelinePanel.tsx:39/44` 还在每次渲染重算 `scorePlayheadSeconds` | 两处 `setInterval(..., 100)` / `(..., 120)` 内直接 `setBeat/setLevel` | 走带位置写 `ref` + `requestAnimationFrame` 直改 DOM（CSS transform / SVG x 属性），只在暂停/停止时落 state；电平表改 CSS 变量或 ref 直写样式 |
| 13 | P2 | 17 个 >80 行函数，重点：`workstation/services/svc/seedvc.py:495 infer`(130)、`workstation/protocols/tool_registry.py:1154 _handle_cover`(107)、`workstation/services/svc/yingmusic.py:526 infer`(106)、`workstation/services/voice_refs/store.py:548 _import_one`(105)、`workstation/services/sovits_svc_infer.py:160 infer`(104)、`workstation/music/mixer.py:178 mix_tracks`(101)、`workstation/api/projects.py:231 upload_project_asset`(101) | 单函数承担"参数校验 + 路径解析 + 子进程 + 错误映射 + 落盘"五职责，分支深度高，测试只能整体覆盖 | `_handle_cover` 内 `if action == ...` 四分支各 30~50 行；`infer` 内 6 个前置校验块串联 | 按 action/阶段拆私有函数；`_handle_cover` 改 handler 字典分发（与 `_TOOL_HANDLERS` 同风格） |
| 14 | P2 | 静默吞异常 7 处：`workstation/music/musicxml_import.py:100`、`workstation/services/svc/install_manager.py:222`、`:299`、`:308`、`:310`（这 5 处为 `except ...: pass`）；`desktop/lib/updater.js:219-224 readJson`、`desktop/lib/updater.js:811 _restoreAfterFailure`（`catch (_error) { return false }`） | 失败被折叠为"无声"：`install_manager` 的 kill/stderr 读取失败只 `pass`（有 `noqa` 注释，属有意）；但 `updater.js:811` 的**回滚失败返回 false 且不致命化** —— 回滚失败意味着安装目录处于半更新态，仅日志留痕 | `_restoreAfterFailure` 全部逻辑包在 `try` 中，`catch` 后 `return false`，调用方仅记录 `rolledBack: false` | 回滚失败必须升级为致命（写 marker 文件 + 下次启动强制修复），并上报 UI；`pass` 类保持但统一走 `logger.debug` 以便排障 |
| 15 | P2 | 重复实现 14 组（见 §三） | 同一规则多处实现，其中 3 组已漂移 | 见 §三逐组证据 | 见 §三修复建议列 |

### P3（可读性/一致性，随手清理）

| # | 严重度 | 位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|----------------|------|------|----------|
| 16 | P3 | 后端 `Any` 236 处：`workstation/mcp/server.py`(35)、`workstation/services/svc/seedvc.py`(31)、`workstation/protocols/tool_registry.py`(20)、`workstation/services/svc/registry.py`(16) | `settings: Any` 出现 **27 次**（`seedvc.py:63-93`、`yingmusic.py:404-510`、`sovits.py`），配置对象退化为任意值，字段改名零编译期提示 | `def _data_root(settings: Any) -> Path`；`getattr(settings, "svc", None)` 链式反射（`yingmusic.py:407/414/499/503`） | 统一 `settings: WorkstationSettings`（`config.py` 已有该类型）；只有测试替身用 `Protocol` |
| 17 | P3 | `workstation/protocols/tool_registry.py:691 _song_pipeline`、`:702 _audio_directory_helpers`、`workstation/audio/timeline_mixer.py:354 _resample_channel`、`:366 _fade_envelope` | 缺返回类型注解的非 `__init__` 函数（全仓 21 处 `def f(...):` 无 `->`，其中 4 处为业务函数） | AST 扫描结果：`def _resample_channel(data, in_rate: int, out_rate: int):` `data` 亦无类型 | 补 `-> Path` / `-> np.ndarray` / `-> object`（代理对象用 `Protocol`） |
| 18 | P3 | `workstation/services/svc/seedvc.py:237 _manifest` 与 `workstation/services/svc/yingmusic.py:269 _read_manifest`；`seedvc.py:315 _validate_audio_path` 与 `yingmusic.py:428 _validate_audio` | 同一职责命名不一致（`_manifest`/`_read_manifest`、`_validate_audio_path`/`_validate_audio`），进一步掩盖了 P2-6 的重复 | 两文件方法名逐一对照 | 合并时统一命名，或先做别名过渡 |
| 19 | P3 | `frontend/src/components/svc/`（`EngineSelect.tsx`、`VoiceRefSelect.tsx`）与 `frontend/src/features/svc/install.ts` | 同一领域（SVC）拆在两个顶层目录，无判别规则；`pages/ModelsPage.tsx:36` 从 `features/svc` 取逻辑、`pages/DuetPage.tsx:10` 从 `components/svc` 取 UI | 目录清单 + 4 处 import 对照 | 二选一：要么 `features/svc/{install.ts,EngineSelect.tsx,...}`，要么全部下沉 `components/` |
| 20 | P3 | `frontend/src/pages/ComposePage.tsx:6`、`pages/LibraryPage.tsx:3-4` | 页面直接 import feature 内部实现文件（`@/features/compose/ComposeToolbar`、`@/features/library/SongLibrary`）而非 feature 的 `index.ts` 公共出口 → feature 内部改名即波及页面 | 3 处深路径 import（同文件其余走 `@/features/timeline` 桶导出） | feature 统一 `index.ts` 出口，页面只从桶导入 |
| 21 | P3 | `workstation/api/audio_files.py:13` 注释；`workstation/services/security_utils.py:1-56` | 注释与代码不符：`audio_files.py` 注明"校验风格复用 services/security_utils.py"，但该模块只剩 `_WS_ROOT` 与一个**无人调用**的 `validate_training_data_dir`；同函数 docstring 声称"api/sovits_svc.py 先调用本函数"，实际全仓无调用方（`tests/test_security_utils.py` 亦不存在，仅历史日志引用） | `grep validate_training_data_dir` 仅命中定义处；`security_utils` 剩余消费者只有 `_WS_ROOT`（4 个 svc 模块） | 删除该函数并把 `_WS_ROOT` 移到 `contracts.py`/`paths.py`；同步修注释 |
| 22 | P3 | `workstation/api/cxfc_plugin.py:31`、`:37`（`# noqa: F401 - 兼容接缝`）；`workstation/mcp/stdio_server.py:48`、`:49` | 4 处显式 unused import（其中 2 处为测试 monkeypatch 接缝，2 处为能力探测） | `noqa: F401` 命中清单 | 保留但集中到 `_compat.py` 并注释原因；探测类改 `importlib.util.find_spec` |
| 23 | P3 | `workstation/services/voice_refs/store.py:111` | `_validate_card` 每次调用新建 `jsonschema.FormatChecker()`（在 `_rebuild_index` 中对每张卡调用 → N 次构造） | `jsonschema.validate(meta, _card_schema(), format_checker=jsonschema.FormatChecker())` | `FormatChecker` 提到模块级常量 |
| 24 | P3 | `workstation/services/song_pipeline.py:64` 与 `workstation/services/duet_pipeline.py:88` | `DEFAULT_ACCOMPANIMENT_GAIN = 0.8` 两处字面量重复（`tool_registry.py:36` 又 import 了前者的常量） | 两处同值定义 | 归一到 `music/mixer.py` 或 config 默认值，其余 import |
| 25 | P3 | `frontend/src/features/compose/StaffScore.tsx:424` | 唯一一处 `console.warn`（后接线性命中回退）；诊断信息未进统一 logger，生产环境不可采集 | `grep console\.` 全仓 1 命中 | 接入现有 `lib/logger`（或静默降级），并补一条可观测指标 |

---

## 三、重复实现清单（成对/成组列出）

| # | 主题 | 位置 A | 位置 B（及更多） | 差异 / 风险 |
|---|------|--------|------------------|-------------|
| 1 | 上传流式落盘（限长 + 空文件 + chunk） | `workstation/api/voice_refs.py:58 _spool_upload` | `workstation/api/projects.py:206 _save_upload`（**逐字节相同**，仅 docstring 不同）；`workstation/api/audio_uploads.py:73-102`（第三份，内联在端点里，多了 `.part` 与 `CancelScope` 包裹） | 三份语义已分叉：A/B 由调用方清理临时文件，C 自带 shield 与 rename；C 的 `CancelScope(shield=True)` 修掉了 Windows 无法删除句柄的缺陷，A/B **没有** → 取消请求时 Windows 上可能残留 `.part`/句柄。建议以 C 为蓝本抽 `api/_upload.py: spool_to(dest, file, max_bytes)` |
| 2 | `_UPLOAD_CHUNK_BYTES = 1024 * 1024` | `workstation/api/voice_refs.py:33` | `workstation/api/projects.py:50`；`workstation/api/audio_uploads.py:33` | 三份魔数常量，同上合并 |
| 3 | 音频扩展名白名单 | `workstation/api/audio_uploads.py:32` `{.wav,.mp3,.flac,.ogg,.m4a}` | `workstation/api/voice_refs.py:31` `{+aac,+opus}`；`workstation/api/projects.py:49` `{+webm,+opus,+oga,+aac}`；`workstation/protocols/tool_registry.py:1407`（=audio_uploads）；`workstation/api/protocol_status.py:35`（=audio_uploads，用于列举）；`workstation/services/svc/yingmusic.py:209`（顺序不同，集合相同） | **已漂移**：`.opus`/`.aac` 在音色库可用、在翻唱上传被拒；`.webm`/`.oga` 仅工程素材可用。属"同一规则 6 份副本"，任何一处新增格式都不会同步 |
| 4 | `_to_http(领域异常 → HTTPException)` | `workstation/api/voice_refs.py:47` | `workstation/api/projects.py:79`；`workstation/api/svc.py:67` | 三份同构映射（A 支持 3 种异常源，B/C 各支持 1 种）。可抽 `api/_errors.py: to_http(exc, mapping)` |
| 5 | 波形峰值降采样（soundfile + 分桶 max） | `workstation/api/audio_files.py:60 compute_peaks`（16~20000 点，带 mtime 缓存） | `workstation/protocols/tool_registry.py:1102-1138`（同算法、同 16/20000 钳制，返回结构同形 `{sample_rate,frames,duration,points,peaks}`） | 两处 bucket 循环逐行相同；协议面与 HTTP 面的峰值口径已有一份是"手抄"，改一处必漏一处 |
| 6 | 原子 JSON 写（临时文件 + `os.replace`） | `workstation/services/voice_refs/store.py:87 write_json_atomic` | `workstation/projects/store.py:210 _write_project`（+`:445` 另一处）；`workstation/services/song_pipeline.py:615 _write_metadata`；`workstation/services/voice_profile_store.py:149 _save_cache`；`workstation/services/svc/manifest.py:278-282`；`workstation/music/draft_registry.py:310 _persist` | **6 份**实现；仅 A 是公开可复用工具，其余各自 mkstemp/named-tmp/exists 清理策略不同（有的 `fsync` 缺失、有的 `finally unlink`）。建议把 `write_json_atomic` 提升到 `workstation/paths.py` 供全部 6 处使用 |
| 7 | 资源 ID 正则 `^[A-Za-z0-9_-]{1,64}$` | `workstation/services/voice_refs/store.py:54 _ID_RE` | `workstation/services/song_pipeline.py:70 _SONG_ID_PATTERN`；`workstation/services/duet_pipeline.py:98 _DUET_ID_PATTERN`；`workstation/api/projects.py:52 _TASK_ID_PATTERN`；`workstation/projects/store.py:43 _PROJECT_ID_PATTERN`（+ `:428`、`store.py:494` 两处内联 `re.match` 同规则） | 7 处同规则；其中 2 处未预编译。规则若需收紧（如禁前后下划线），要改 7 处 |
| 8 | "resolve + is_relative_to" 路径白名单 | `workstation/protocols/tool_registry.py:1142 _resolve_within`（唯一封装成函数的） | 另有 ≥10 处手写：`services/svc/seedvc.py:335/364/382`、`yingmusic.py:438/458/476`、`voice_refs/store.py:141/157/499`、`services/voice_refs/abtest.py:60`、`api/audio_files.py:52/188`、`api/projects.py:288`、`api/protocol_status.py:77`、`api/audio_uploads.py:69`、`api/cover.py:108`、`audio/timeline_mixer.py:58`、`projects/store.py:111`、`services/voice_profile_store.py:91`、`services/sovits_svc_infer.py:112` | 安全口径本应单点；现为"复制粘贴的安全惯性"。差异：有的先 `resolve()` 再比，有的直接 `is_relative_to`；有的额外拒符号链接（`store.py:135/151`），有的不拒 |
| 9 | 音高 / 半音表 | `workstation/music/score.py:176 _PITCH_BASE` + `:179 _PITCH_PATTERN` | `workstation/music/arranger.py:37 _CHORD_ROOTS`（同 7 个音名映射）+ `:53 _PITCH_NAMES`；`frontend/src/features/compose/music/pitch.ts:10 SEMITONE_BASE` + `:11-12 SHARP/FLAT_NAMES`；`workstation/music/accompaniment.py:60 _CHORD_PATTERN`（第三个音高正则） | 前后端 4 份；`pitch.ts:2` 注释自认"与后端 score.py 语义一致"，但**无跨层契约测试**保障（后端改记谱语义，前端静默漂移） |
| 10 | 和弦性质 → 半音间隔 | `workstation/music/accompaniment.py:63-68 _INTERVALS_*`（`_quality_intervals` 支持 maj/min/dim/aug/sus2/sus4 与 7/9/11 扩展） | `workstation/music/arranger.py:43-50 _CHORD_INTERVALS`（只支持 `""/m/7/maj7/dim/aug`） | **两个和弦解析器并存且能力不同**：同一和弦标记 `Cm7b5`/`Dsus4` 在伴奏轨渲染与自动编排下会产生不同结果；`arranger.py:79 _parse_chord` 与 `accompaniment.py:102 chord_to_midi_notes` 各自独立 |
| 11 | 拍 ↔ 秒换算 | `frontend/src/features/compose/music/pitch.ts:82 beatsToSeconds` / `:87 secondsToBeats` | 实际使用处全部**内联公式**：`compose/music/playback.ts:172/189/238/239/251/282/322`、`features/timeline/AudioTimelinePanel.tsx:39/44` | 导出的两个函数**零调用**（死代码），而 9 处手写 `(beat*60)/bpm` / `(sec*bpm)/60`。一旦 BPM 语义改动（如支持变速），必漏 |
| 12 | 混音语义（solo/muted、有效增益、线性淡入淡出） | `workstation/audio/timeline_mixer.py:65 plan_timeline`（`:79 solo_active`、`:92 track_gain`、`:105-107 gain/fade`）+ `:366 _fade_envelope` | `frontend/src/features/timeline/model.ts:52 isTrackAudible`、`:58 effectiveGain`、`:66 fadeGainAt`、`:82 fadeAutomationPoints`；`features/timeline/playback.ts:29 buildClipPlaybackPlan` 再次复述 | 本地试听与后端混音是**两条实现同一套规则**；`model.ts:64` 注释"与后端 `_fade_envelope` 语义一致"即为手工承诺。无一致性测试（后端单测与前端单测各测各的） |
| 13 | 22 条命令的编辑器语义 | `workstation/music/draft_registry.py:762 _APPLY_DISPATCH` + `_cmd_*`（约 `:420-760`） | `frontend/src/api/mock/handler.ts:179 applyEdit`（135 行）+ `:314 mockCommandResult`（含 5 个错误码字面量） | Mock 用手写 TS 复刻了命令合法/幂等/错误码语义（如 `delete_note` 主旋律保底、`set_bpm` 等值空操作）。契约 `contracts/command-protocol.schema.json` 是共同真相，但 **Mock 未由契约驱动**，命令升到 1.3.0（22 条）后 Mock 只能靠人跟 |
| 14 | 阶段进度表 | `workstation/services/song_pipeline.py:54 _STAGE_PROGRESS` | `workstation/services/duet_pipeline.py:76 _STAGE_PROGRESS` | 同构机制（`{stage: (lo, hi)}` + 读取辅助）复制两份，阶段名不同属合理，但"进度换算/归一"的实现也是两份 |

补充（不计入 14 组，属轻微）：`clamp` 三份 —— `frontend/src/features/compose/music/pitch.ts:92`、`frontend/src/features/timeline/model.ts:30`、`frontend/src/app/layout/preset.ts:37 clampNumber`。

---

## 四、性能热点（静态判断，未实测）

| # | 位置 | 触发条件 | 复杂度 / 代价 | 建议 |
|---|------|----------|---------------|------|
| 1 | `workstation/api/exports.py:225/240` | 每次导出 MIDI/MusicXML/WAV/MP3 | music21 全谱构建 + 文件往返 + ffmpeg 子进程，**同步占住唯一事件循环**；MP3 路径可达数秒 | `asyncio.to_thread` 或 jobs 队列 |
| 2 | `workstation/api/audio_files.py:60/146` | 首次请求某音频波形（缓存未命中） | 整文件 `sf.read` + 逐桶循环；O(样本数)，内存 O(文件大小)，**阻塞事件循环** | `to_thread` + 分块流式 `soundfile.blocks()` |
| 3 | `workstation/music/draft_registry.py:845/871/898` | 每次交互式编辑命令（打字级频率） | ①2×整谱 `deepcopy` ②全谱 jsonschema ③整份 JSON 重写 ④响应再深拷贝；对音符数 O(n)×4 | 路径级 diff + 增量校验 + 写节流 |
| 4 | `workstation/music/draft_registry.py:241/886` | 长时间运行 + 多草稿 | 常驻内存 ≈ Σ(草稿整谱 × min(编辑次数,100))；无周期淘汰 | 周期清扫 + 空闲 LRU |
| 5 | `workstation/services/voice_refs/store.py:263/298/284` | 每次音色库列表 / 批量导入 | 列表：全量读+解析+排序，每请求 O(n)；导入 N 卡：N 次"读全文→写全文"→ O(n²) | mtime 缓存 + 批量单次写 |
| 6 | `workstation/music/draft_registry.py:1043/1089` | 每次 `/drafts` 列表 | 每次 `listdir` + N 次 `stat`（N=草稿数） | 一次性水合 + 负缓存 |
| 7 | `frontend/src/features/compose/music/playback.ts:185/249`；`features/timeline/playback.ts:280` | 播放中 | 10 Hz / 8.3 Hz `setState` → 消费树重渲染；`AudioTimelinePanel.tsx:39/44` 每帧重算 | rAF + ref/DOM 直改 |
| 8 | `frontend/src/api/http.ts:10` + `api/mock/*` | 页面加载（生产） | 1.43 k 行 Mock 进主 bundle，首屏解析成本 | 动态 import / 构建期剔除 |
| 9 | `workstation/api/projects.py:195`（`_transcode_to_wav` 内 `subprocess.run`） | 上传非 WAV 素材 | ffmpeg 转码同步执行；若从 `async` 端点直调即阻塞（`upload_project_asset` 为 `async def`，`:231`） | 与 #1 同口径处理 |
| 10 | `frontend/src/features/compose/StaffScore.tsx:173-174` | 每次乐谱/缩放变化 | `rows`→`computeRowLayout` 全量重算（已用 `useMemo`，但依赖 `score` 整对象 → 任一命令返回新快照必全量重排） | 按 track/行分片 memo，或对 `score` 用结构指纹分片 |

---

## 五、前 5 项优先处理（按性价比排序）

1. **抽 `api/_upload.py` 统一上传落盘（消除 3 份副本 + 3 个魔数，并补齐 `CancelScope` 修复）** — 约 40 行新增，删除 ~70 行重复；直接消除 Windows 取消请求残留文件的隐患，并为后续"扩展名白名单单一来源"铺路。证据：§三 组 1/2。
2. **把 `exports.py` / `audio_files.py` 的阻塞调用移出事件循环（`asyncio.to_thread`）** — 改动局部、风险低、收益立刻可见（导出/波形不再冻结 SSE 与 health）。同仓已有正确范式（`song_pipeline.py:446`）。证据：P1-1、P1-2。
3. **合并 `seedvc.py` / `yingmusic.py` 到公共基类** — 152 行逐字节重复，第三个引擎（`sovits.py`）已在旁边，越晚抽成本越高。证据：P2-6。
4. **清理 18 处死代码，并把 `pitch.ts:82/87` 改为唯一换算入口** — 纯删除 + 替换 9 处内联公式，零行为变化，立刻减少"改一处漏九处"。证据：§一 死代码清单、§三 组 11。
5. **生产包移除 Mock 层（`http.ts:10` 改动态 import）** — 一行改动级别，直接减主 bundle 体积与首屏解析，同时让 Mock 边界显性化。证据：P2-7。

> 若只做一项：做 #2。它把"单 worker 被一次导出/波形请求拖死"的尾部风险降为零，且不触碰契约与业务语义。

---

## 附 A · 死代码明细（18 处，含判定依据）

后端（3）：

| 位置 | 符号 | 判定 |
|------|------|------|
| `workstation/services/security_utils.py:17` | `validate_training_data_dir` | 全仓唯一命中为定义处；docstring 声称的调用方 `api/sovits_svc.py` 已不再调用；`tests/test_security_utils.py` 已不存在（仅 `round15_vws_*.log` 历史日志引用） |
| `workstation/audio/timeline_mixer.py:436` | `read_wav_duration` | 唯一命中为定义处；docstring 称"供 API/测试核对"但无调用方（与 01 号报告 P3-24 重复，去重口径一致） |
| `workstation/music/draft_registry.py:408` | `_track_path_prefix` | 唯一命中为定义处；`changed_paths` 前缀实际在各 `_cmd_*` 内直接字面量拼接（如 `:434`、`:441`） |

前端（11 函数 + 4 类型）：

| 位置 | 符号 |
|------|------|
| `frontend/src/features/compose/music/commands.ts:216` | `buildUndoCommand` |
| `frontend/src/features/compose/music/commands.ts:220` | `buildRedoCommand` |
| `frontend/src/features/compose/music/commands.ts:224` | `buildValidateCommand` |
| `frontend/src/features/compose/music/commands.ts:228` | `buildSubmitCommand` |
| `frontend/src/features/compose/music/pitch.ts:82` | `beatsToSeconds` |
| `frontend/src/features/compose/music/pitch.ts:87` | `secondsToBeats` |
| `frontend/src/features/compose/music/scoreLayout.ts:248` | `reorderIndexForBeat` |
| `frontend/src/features/compose/music/scoreLayout.ts:262` | `trackById` |
| `frontend/src/features/compose/music/inventory.ts:143` | `findStyle` |
| `frontend/src/features/timeline/model.ts:241` | `findAsset` |
| `frontend/src/api/queries.ts:155` | `useTaskQuery` |
| `frontend/src/components/svc/EngineSelect.tsx:29` | `isEngineReady` |
| `frontend/src/app/shortcuts/registry.ts:85` | `definitionFor` |
| 类型（未使用） | `api/types.ts:91 SubmitResult`、`:124 DraftListResponse`、`:621 ExportRequest`、`:741 MockDb` |

> 判定方法：对 `frontend/src` 全部 `export` 声明做全仓 token 引用计数（含测试、含 `index.ts` 重导出），计数为 1（仅声明处）者入选，再逐条人工 grep 复核。后端同法处理 706 个 `def/class`。路由处理函数（装饰器注册、仅出现 1 次）已人工排除。

## 附 B · 方法与局限

- 工具：Python `ast` 脚本统计函数长度/参数/异常处理器/`Any`；token 索引做引用计数；`Compare-Object` 做文件级重复度量；定点阅读确认每个结论。
- 局限：①性能均为静态判断，**未压测**，复杂度结论基于调用形态与数据规模假设；②"未使用"判定为文本级，动态调用（`getattr`、字符串注册表）已人工排除但仍有残余风险（如 `_TOOL_HANDLERS` 为常量字典，已确认非动态）；③`engines/`、`vendor/` 第三方代码不计入；④本报告不含功能正确性与安全结论。
