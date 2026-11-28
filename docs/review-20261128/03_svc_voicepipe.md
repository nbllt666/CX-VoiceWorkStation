# 03 只读审查：SVC 引擎抽象 / 安装器 / 合成流水线 / 音色库

- 审查日期：2026-11-28
- 审查方式：只读静态审查（未运行代码、未调用真实引擎、未下载权重）
- 审查域：`workstation/services/svc/*`、`install_manager`、`song_pipeline`、`duet_pipeline`、`singing_engine`、`sovits_svc_infer`、`vocal_analysis`、`vocal_separator`、`cxfc_registration`、`voice_refs/*`、`voice_profile_store`、`tools/install_svc_engine.py`（安装器实现）、`contracts/{svc-engine-manifest,enginepack-lock,voice-ref}.schema.json`
- 严重度定义：P0=可导致宿主文件被越权写入/删除或数据不可恢复；P1=功能必错/阻塞事件循环/契约违背；P2=可靠性、清理、一致性缺陷；P3=可维护性/一致性瑕疵

## 一、结论摘要

整体架构方向正确：三引擎经 `svc/registry` 统一收敛、零样本引擎由 manifest 驱动、安装走 staging + 原子提交、音色卡走 staging + `os.replace` + 契约校验、流水线用 `asyncio.to_thread` 包裹阻塞步骤。核心结构（DTO / 错误码表 / 就绪 DTO）确实是同构的，值得保留。

但存在 **1 个 P0**：`tools/install_svc_engine.py` 的差分包应用路径，直接以 lock 内的 `files[].path` 与 deletions 文件名拼接 `target / engine_rel` 并执行 `copy2` / `unlink`，**没有 `..`／绝对路径／盘符校验**。lock 与 deletions 都来自引擎包内容（外部介质），因此恶意/损坏的包可越权写入或删除 `engines/` 之外的任意文件。这与同文件 `build_enginepack.extract_archive` 使用 `tarfile filter="data"` 的防护水平不一致，属明确的防护缺口。

**6 个 P1** 集中在四处：
1) 差分包应用是「就地覆盖 target」，非 AGENTS §7.3 要求的 staging + 原子 rename，中断即留下混版引擎目录而旧 `engine.json` 仍让它显示 ready；
2) A/B 试听传 `reference_audio_path` 却不传 `allowed_audio_root`，走 `sovits_svc` 时必然 502（白名单默认只含 `data/input`）；
3) 音域分析/建卡/画像扫描这类 pyin 重计算直接在 async 路由里同步执行，会长时间阻塞事件循环；
4) 路径解析口径不统一（`yingmusic` / `duet` 用 CWD 相对的 `Path.resolve()`，违反 rules-0 §三「禁相对 CWD」，且与 `seedvc` 的项目根锚定相反）。

另有 **28 个 P2**、**5 个 P3**：三引擎超时/错误码/探测口径不一致、安装成功后 `yingmusic` 预检缓存未失效（最长 60s 假未就绪）、`_collect_latest_audio` 并发时可能取错产物、`svc-results` 与 `data/separation` 中间产物无回收、两条流水线均无取消/重试/并发上限、索引与磁盘失配无自愈、`voice_profile_store` 缓存临时文件名无 uuid 且无锁等。

## 二、问题清单

### P0

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P0 | `tools/install_svc_engine.py:443-455`、`472-478` | 差分包应用时，以 lock 的 `files[].path` 去掉 payload 前缀后直接 `staging / engine_rel`、`target / engine_rel` 拼路径并 `copy2`，未校验 `..`/绝对路径/盘符 | `engine_rel = rel[len(_PAYLOAD_PREFIX):]` 后立刻 `destination = staging / engine_rel`；`rel` 来自 `engine.lock.json` 的 `files[].path`，而 `contracts/enginepack-lock.schema.json:67-71` 对该字段只要求 `minLength:1`，无路径模式约束。若 `rel = "payload/../../evil.bin"`，`Path` 拼接后越出 `engines/` | 抽出 `_safe_rel(rel)`：`PurePosixPath` 校验非绝对、无 `..`、无盘符，`resolve()` 后再断言 `is_relative_to(extract_dir/staging/target)`；不通过即 `emit.error` + 非 0 退出，不写任何文件 |
| P0 | `tools/install_svc_engine.py:480-484` | 同上，`deletions` 中的相对路径直接 `target / engine_rel` 后 `unlink()`，可删除引擎目录外任意文件 | `obsolete = target / engine_rel`；`deletions` 由 `_read_deletions(extract_dir)` 从包内文件读取，来源不可信；绝对路径（如 `C:/...`）会使 `Path` 拼接丢弃 `target` 前缀 | 与上条共用 `_safe_rel` 校验，并对 `unlink` 目标额外断言 `is_relative_to(target)` 且存在；校验失败按「包损坏」整体回滚 |

### P1

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P1 | `tools/install_svc_engine.py:472-478`（对比 `336-350`） | 差分包应用不是原子操作：逐文件 `copy2` 覆盖**现有** `target`，与 AGENTS §7.3「安装/差分应用必须走 staging + 原子 rename，失败清理 staging 并回滚」不符；进程在覆盖中途被杀会留下混版目录，而旧 `engine.json` 仍在，`manifest_reasons` 只查文件存在性 → 仍报 ready | 整包安装用 `_commit_staging`（target→backup→staging→target），差分路径却是「先备份副本，再原地覆盖 target」，之后才 `write_manifest` | 差分也改为：在 `staging` 内合成完整目录（复制 base 未变更文件 + 变更文件 + 删除 obsolete）→ 校验全量哈希（已有 `487-491` 逻辑可复用）→ 最后 `_commit_staging` |
| P1 | `workstation/services/voice_refs/abtest.py:182-190` + `workstation/services/svc/sovits.py:154` + `workstation/services/sovits_svc_infer.py:75-79` | A/B 试听用 `sovits_svc` 必然 502：请求未设 `allowed_audio_root`，sovits 适配器传 `None`，inferer 回退白名单 `data/input`；但 `_validate_input_audio` 允许 `data/input`、`data/voice_refs`、`data/music/songs` 三处，而 `store.resolve_path()` 的参考音频位于 `data/voice_refs` | `SvcRequest(engine=..., audio_path=str(audio), reference_audio_path=str(reference), voice_ref_id=...)` 未含 `allowed_audio_root`；`SoVITSSVCInferer` 构造 `allowed_audio_root=request.allowed_audio_root`（`None`）→ `_WS_ROOT/data/input` | 在 `run_ab` 里显式传 `allowed_audio_root`（取 `_allowed_input_roots()` 的公共根或按本次 `audio` 的根），并补一条 A/B 走 sovits 的回归用例 |
| P1 | `workstation/api/voice_refs.py:129`、`workstation/api/cover.py:152`、`127`、`182`、`workstation/services/vocal_analysis.py:167` | pyin/librosa 重计算在 async 路由内同步执行，长时间阻塞事件循环（rules-0 §三 `async` 约束与「不阻塞事件循环」精神） | `create_card()` 内部依次做 `normalize_reference`（含 librosa 重采样）→ `analyze_reference` → `_segment_stability` 最多 6 段 `analyze_pitch`，全部同步；`analyze_with_separation()` 是 `async def` 但 `analyze_pitch(...)` 直接调用（`vocal_analysis.py:167`）；`cover.py:127 get_profile` / `:182 list_profiles` 会扫描并分析最多 30 个 wav/speaker | 统一改为 `await asyncio.to_thread(...)`（`vocal_analysis.py:167/179`、`api/voice_refs.py:129/170`、`api/cover.py:127/182`），并对 `list_profiles` 增加缓存或后台预热 |
| P1 | `workstation/services/svc/yingmusic.py:436`、`474`；`workstation/services/duet_pipeline.py:129` | 路径解析以 CWD 为基准，违反 rules-0 §三「禁相对路径 / 必须 `os.path.dirname(os.path.abspath(__file__))` 锚定」；且与 `seedvc`（`manifest.resolve_project_path` 锚定项目根）口径相反，从不同 CWD 启动服务时同一 `audio_path` 一会通过一会 400 | `resolved = Path(audio_path).resolve()`；`candidate = (root / voice_ref_id / "ref.wav").resolve()`；`if not Path(audio_path).is_file()` | 全部改走 `manifest.resolve_project_path()`；`duet_pipeline` 补 `_resolve_audio_path()` 统一入口 |
| P1 | `workstation/services/svc/install_manager.py:268` + `workstation/services/svc/yingmusic.py:70` | 安装成功后只失效 `registry` 的 60s 就绪缓存，未失效 `yingmusic` 的 `_precheck_cache`（另有 60s TTL）；`invalidate_precheck` 全仓无调用点 → 安装成功即刻查询安装状态为 succeeded，但 `GET /engines` 在该窗口内仍给「预检失败」假未就绪 | `_finalize` 只调 `registry.invalidate_readiness(task.engine_id)`；`grep invalidate_precheck` 仅命中定义处 | `_finalize` 成功分支追加 `importlib.import_module(...yingmusic).invalidate_precheck(engine_id)`（或把预检缓存下沉到 registry 统一失效） |
| P1 | `workstation/services/svc/yingmusic.py:212-225`、`607-616` | 无 `{output}` 占位符时，靠「`<entry>/outputs` 目录中 mtime ≥ started_at-1s 的最新音频」认领产物；两个任务并发推理同一引擎时会互相认领对方产物，导致成品音色错配（且 `_move_or_convert` 会把别人的文件 `move` 走） | `_collect_latest_audio(collect_dir, started_at)` 只看目录与 mtime；`collect_dir = self._collect_dir(entry)` 是全局固定目录 | 推理前记录目录快照（文件名集合），只认领新增集合内的文件；或给子进程注入独立 `--output`/临时 CWD（`cwd` 指向本次 `<data>/tmp/<uuid>`），并在 manifest 增加输出目录字段（走 s0601） |

### P2

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P2 | `workstation/services/svc/manifest.py:107-201`、`175-178` | manifest 校验只做「字段存在 + 少数枚举」，未实现契约的 `additionalProperties:false`、`weights[].sha256` 正则、`installed_at` date-time；且运行期**从不校验权重 sha256** → 权重被截断/替换仍 `ready=true` | 契约 `svc-engine-manifest.schema.json:22/95-99`；实现仅 `for key in ("id","revision","sha256","path"): if key not in item` | 直接改用 `jsonschema.validate`（与 `voice_refs.store._validate_card` 同法），并在 `_missing_runtime_files` 增加可选 sha256 抽样校验（大文件可按首尾块 + size 折中，或仅在安装/导入时全量校验） |
| P2 | `workstation/services/sovits_svc_infer.py:44-47` | 超时 terminate→kill 后，若 `kill` 后 5s 仍未退出则静默 `pass`，进程成为无人看管的孤儿（持 GPU 显存）；无 `returncode` 记录、无后续告警 | `except asyncio.TimeoutError: pass` | kill 后仍失败时记录 pid + 命令到日志并抛出可读错误；Windows 下可考虑 `taskkill /T /F`（需 `dangerously` 级显式动作）或 `CREATE_NEW_PROCESS_GROUP` + `send_signal(CTRL_BREAK)` |
| P2 | `workstation/services/sovits_svc_infer.py:21`、`sovits.py:165-170` | sovits 超时硬编码 300s 且错误文案写死「300s」，不可经配置/`engine_params` 覆盖；与 seedvc（默认 900、上限 1800）、yingmusic（同）不一致 | `_INFER_TIMEOUT_SECONDS = 300.0`；`raise SvcError("SVC_INFER_TIMEOUT", "So-VITS-SVC 推理超时（300s）")` | 超时改由 `engine_settings("sovits_svc")["timeout_seconds"]` + `engine_params.timeout_seconds` 解析，文案用实际值 |
| P2 | `workstation/services/svc/sovits.py:96-117` | sovits 就绪探测完全不读 `engine.json`，只看引擎目录与解释器是否存在，与 AGENTS §7.2「manifest 是就绪状态唯一真相源」冲突；`models_count` 也只扫本地 models_dir | `probe()` 中无 `manifest_reasons` 调用 | 至少接入 `manifest_reasons()` 做交叉校验；若刻意豁免，应在 AGENTS/manifest 契约中登记例外 |
| P2 | `workstation/services/svc/seedvc.py:317-323`、`workstation/services/svc/sovits.py:134-139`、`yingmusic.py:431-435` | 同类「调用方参数错误」返回的 code/status 不一致：seedvc 用 `SVC_INFER_FAILED` + 覆写 `status_code=400`；sovits 缺 `model_path` 返回 `SVC_INFER_FAILED`（502）；yingmusic 缺 `audio_path` 也是 `SVC_INFER_FAILED`（默认 502，但 `details` 无 400） | 三处代码并列 | 在 `base.ERROR_STATUS_CODES` 增加 `SVC_REQUEST_INVALID: 400`，三引擎统一使用；`seedvc` 的 `status_code=400` 覆写改为该码 |
| P2 | `workstation/services/svc/registry.py:130` | `factory()` 无参调用（sovits 分支却传 `settings`），导致 `SeedVCEngine/YingMusicEngine` 忽略注入配置、每次回读全局单例；单测只能靠 monkeypatch 全局 | `return factory()` vs `create_engine(settings)` | 统一 `factory(settings=settings)`（三工厂签名本就兼容），失败再回退无参 |
| P2 | `workstation/services/svc/seedvc.py:93-100`、`517-518` | `SvcRequest.allowed_audio_root` 被 seedvc/yingmusic 完全忽略（只有 sovits 用），流水线传参形同虚设；且 seedvc 白名单的 songs 根写死 `data_root/music/songs`，不读 `settings.music.songs_dir` | `_allowed_audio_roots()` 仅 `data_root/"music"/"songs"` | 白名单统一由 `allowed_audio_root`（调用方声明）∪ 配置根计算；seedvc 白名单补 `settings.music.songs_dir` |
| P2 | `workstation/services/duet_pipeline.py:70`、`489` | duet 把 `allowed_audio_root` 设为 `data/` 根，sovits 白名单因此放宽到**整个 data/**（含 `data/models`、`data/voice_profiles` 等），削弱了白名单意义 | `_AUDIO_ALLOWED_ROOT = _VWS_ROOT / "data"` | 传 `data/duet` 或本次 `task_dir`；若需兼容 `data/input`，改为显式列出所需多根（需适配器支持多根） |
| P2 | `workstation/services/duet_pipeline.py:126-130`；`workstation/api/duet.py`（无路径校验） | duet 的 `audio_path` 只校验 `is_file()`，无受控目录约束 → 任意本地可读音频文件可被读入并复制进 `data/duet/<id>/`（本地服务、无鉴权的放大攻击面） | `if not Path(audio_path).is_file(): raise ValueError(...)`；API 层 `CreateDuetRequest` 直接透传 `params` | 与 `api/cover.py:_validate_input_path` 对齐，强制 `data/input`（或上传落点）之内 |
| P2 | `workstation/services/song_pipeline.py:509-510`、`duet_pipeline.py:367-368`；`workstation/api/*.py`（无 cancel 端点） | 两条流水线都没有取消/重试：`CancelledError` 直接 `raise` 且不落盘 → 磁盘 `metadata.json` 永久停在 `running`（仅靠读时归一兜底）；失败后只能整单重跑，无法从失败阶段续跑 | `except asyncio.CancelledError: raise`（无 metadata 更新）；`_bg_tasks` 只在 `_on_bg_done` 弹出，无 cancel 入口 | 提供 `cancel(song_id)`（`task.cancel()` + 写 `status=cancelled`）；失败任务支持「从 stage 重跑」（缓存前序产物） |
| P2 | `workstation/services/song_pipeline.py:345`、`duet_pipeline.py:246` | 无并发上限/背压：每次 submit 立即 `create_task`，N 个请求可同时拉起 N 个 demucs/SVC 子进程（显存/CPU 打满，且 `PROCESS` 级别失败会互相影响） | `asyncio.get_running_loop().create_task(self._run_pipeline(record))` 无信号量 | 引入模块级 `asyncio.Semaphore`（如 1–2），或在 `workstation/jobs` 有界队列中排队（AGENTS §六 已声明 jobs 队列，可复用） |
| P2 | `workstation/services/song_pipeline.py:614-625` | `_write_metadata` 在事件循环内做同步 `write_text` + `os.replace`，每个阶段至少 2 次（`_begin_step`/`_end_step`），叠加 SSE 发布 | 同步 IO 直接在 coroutine 内 | 改为 `await asyncio.to_thread(self._write_metadata, record)` 或落盘节流（合并 100–200ms 内的多次状态变更） |
| P2 | `workstation/services/song_pipeline.py:557-562`、`vocal_separator.py:145-148` | 中间产物无回收：`_run_svc` 把 `svc-results/<converted>` **复制**进歌曲目录后不删源；`VocalSeparator._new_output_dir()` 每任务新建 `data/separation/<uid>/` 且永不清理（duet 复制后同样不删） | `shutil.copyfile(converted, vocal_svc)`（无 unlink）；`out_dir.mkdir(...)` 无回收策略 | `copyfile` 后 `unlink` 源（duet 用的 `shutil.move` 已是正确范例）；为 `data/separation`、`data/svc-results`、`ab/` 增加 TTL 清理任务或交付前清理脚本 |
| P2 | `workstation/services/song_pipeline.py:511-522` | 失败时的部分产物（`accompaniment.wav`/`vocal_raw.wav`/`final.wav` 半成品）与 `files` 字段不一致，无标注「无效」；前端按 `files` 展示可能播到半成品 | 失败分支只 `_fail_current_step` + `_write_metadata` | 失败时清理或标记 `files` 中未完成项；metadata 增加 `partial=true` |
| P2 | `workstation/services/voice_refs/store.py:263-281` | `index.json` 一旦可读就永不与磁盘对账；只有「文件缺失/损坏」才 `_rebuild_index()`。`create_card` 在 `os.replace(staging, final)` 与 `_replace_in_index` 之间崩溃 → 卡片存在但列表永久不可见（反之删卡后崩溃 → 列表出现幽灵卡） | `_load_index` 仅校验 `cards` 是 list | 在 `list_summaries` 增加轻量对账（比较 `root` 下目录数/索引条数，或按 mtime 定期重建）；或把索引降级为缓存、以目录扫描为准 |
| P2 | `workstation/services/voice_refs/store.py:696` | 多卡包导入非事务：`[_import_one(d) for d in card_dirs]` 任一卡失败即抛错，但此前已发布的卡不会回滚 → 部分导入且前端只看到 500 | 列表推导直接串行发布 | 先全部校验到 staging，全部通过后再统一发布（或返回部分成功清单 + `failed[]`） |
| P2 | `workstation/services/voice_refs/store.py:484-508` | zip 解包总量限制基于 `ZipInfo.file_size`（包头声明值，可伪造）；实际 `copyfileobj` 流式写入无累计上限 → 声明很小、实际很大的压缩炸弹可写满磁盘 | `total = sum(max(0, info.file_size) for info in infos)` 仅比声明值 | 解包时按实际写入字节累计计数，超限即中断并清理；另校验压缩比上限 |
| P2 | `workstation/services/voice_profile_store.py:149-160` | 缓存落盘用固定 `with_suffix(".json.tmp")`（无 uuid）且无锁；`get_profile` 由 `duet` 经 `asyncio.to_thread` 并发调用（两路）、`cover` 路由亦调用 → 同 speaker 并发写同一 tmp，`os.replace` 可能抛错或读到半截 | `tmp_file = cache_file.with_suffix(".json.tmp")` | 用 `store.write_json_atomic`（带 uuid 的 tmp）替换；并给 `get_profile` 加 per-speaker 的 `threading.Lock` 或 `functools.lru_cache` 式去重 |
| P2 | `workstation/services/voice_refs/analyze.py:354` + `contracts/voice-ref.schema.json:89` | `prepare_reference` 用 `cfg.sample_rate` 归一化，但契约把 `audio.sample_rate` 锁死 `enum:[44100]`；若配置改为非 44100，建卡必然在 `_validate_card` 处 400（错误信息误导为「不符合契约」），而 `probe_conformance` 又恒按 44100 判定 → 导入永远重算 | `sample_rate = int(getattr(cfg, "sample_rate", TARGET_SAMPLE_RATE) ...)`；契约 `"enum": [44100]` | 移除该配置项（契约值优先）或在 config 契约中把枚举放宽；两者只能留一个真相源 |
| P2 | `workstation/services/voice_refs/store.py:329-401` | 建卡无内容指纹去重（同音频可无限重复建卡），与 rules-0 §二-4「MD5 内容指纹防重复」不符 | `create_card` 只生成新 id，未比对 `ref.wav` 摘要 | 建卡时计算归一化音频的 MD5，命中已有卡则 409 + 返回既有 id（或复用） |
| P2 | `workstation/services/voice_refs/abtest.py:191`、`176-205` | A/B 直接调用 `engine.infer()`，绕过 `registry.infer()` 的诊断环与统一异常收敛（与「只经 registry 调用引擎」的自我声明不符）；`ab/<job_id>/` 产物永久累积且无清理接口 | `result = await engine.infer(request)`；`job_dir.mkdir(...)` 后无删除路径 | 改调 `registry.infer(request)`；为 ab 目录加 TTL/数量上限清理 |
| P2 | `workstation/services/voice_refs/abtest.py:111-117` | 评分回写把「A/B 均值」直接覆盖整卡 `rating`，只提交单侧评分也会被当成整卡评分；历史评分无保留 | `average = int(sum(values)/len(values)+0.5)` → `store.update_card(rating=...)` | 明确语义（A/B 结果单独存 job，人工结论才写卡），或改为「与既有 rating 加权/取较大」并保留 `rating_history`（需契约变更） |
| P2 | `workstation/services/svc/install_manager.py:162-206`、`287-311` | 安装器缺两项工程保护：①无磁盘空间预检（venv + wheelhouse + 权重可达数 GB，空间不足时在 pip 中途失败）；②`shutdown()` 先 `reader.cancel()` 再 `terminate()`，`_consume` 的 `finally` 在已取消上下文里 `await stderr_reader` 会再抛 `CancelledError`，`_finalize` 不执行、任务态不落定 | `task.reader.cancel()` 在 `process.terminate()` 之前；`finally: await stderr_reader` | 安装前 `shutil.disk_usage(engine_root)` 与包内声明大小比对；`shutdown` 改为先 terminate/kill 再 cancel，或吞掉收尾阶段的 `CancelledError` 并显式 `_finalize` |
| P2 | `tools/install_svc_engine.py:191-199` | 跨进程无安装互斥：`_prepare_staging` 对固定名 `.{dir}.staging` / `.{dir}.extract` 直接 `rmtree`，若 API（`install_manager`）与 CLI/enginepack 同时安装同一引擎，会互删对方的 staging → 半成品 + 假失败 | `staging = engine_root / f".{dir_name}.staging"`；`if path.exists(): shutil.rmtree(path)` | 引入文件锁（`msvcrt.locking` / `portalocker` 或 `O_EXCL` 锁文件）覆盖整个安装事务；staging 名带 pid/uuid |
| P2 | `workstation/services/vocal_separator.py:189` | `process.returncode or 0` 把 `None`（进程未正常 reap、被外部杀掉等）当成成功返回码 0，随后靠「产物不存在」兜底报错，错误信息误导（应报子进程异常退出） | `return stdout, stderr, process.returncode or 0` | 显式判断 `returncode is None → SeparationError("子进程未返回退出码")` |
| P2 | `workstation/services/svc/yingmusic.py:228-242`、`633-640` | `_move_or_convert` 转换失败回退 `copyfile` 时**不删除源文件** → 引擎 `outputs/` 目录持续增长；`_collect_dir` 把 `<entry>/outputs` 硬编码（manifest 契约 1.0 无该字段），真实 CLI 若改输出路径会静默失败并对旧文件误认领 | `shutil.copyfile(...)` 后无 `source.unlink()`；`return entry.parent / "outputs"` | 回退分支补 `unlink`；把输出目录纳入 manifest 契约（s0601）或写入 `engine_settings()` 覆盖项 |
| P2 | `workstation/services/singing_engine.py:120-128` | Mock 引擎对整音符一次性 `struct.pack(f"<{n_frames}h", *generator)` 生成元组：`n_frames = beats*60/bpm*44100`，`beats` 无上限时单音符即可占用数百 MB（内存放大，DoS 面在 CXFC `/call` 可达） | `struct.pack(f"<{n_frames}h", *(int(...) for i in range(n_frames)))` | 分块写入（如每 1 秒一次 pack/writeframesraw）；对 `beats`/总时长设上限并报 `ValueError` |
| P2 | `workstation/services/cxfc_registration.py:245-258` | 惰性 `httpx.AsyncClient` 单例无锁：并发首次调用可创建两个客户端，其中一个永不 `aclose()`（连接/文件句柄泄漏）；`stop()` 只关最后赋值的那个 | `if self._client is None: self._client = await asyncio.to_thread(...)` 之间存在 await 间隙 | 用 `asyncio.Lock` 或初始化期（lifespan 启动）即创建 |

### P3

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P3 | `workstation/services/svc/sovits.py:43-51`、`seedvc.py:289-312`、`yingmusic.py:393-402` | `list_models` 返回形状三引擎完全不同（sovits：`name/path/created/g_model/d_model`；seedvc：`id/name/type/path/revision/exists`；yingmusic：`id/revision/sha256/path/exists`），文档称「形状由各引擎定义」，但前端/工具面需要分支处理，违背「同构」初衷 | 三个 `list_models` 实现并列 | 契约层定义统一 `models[]`（`id/name/type/path/exists/revision/sha256`），sovits 用 `g_model/d_model` 作为 `type` 细分 |
| P3 | `workstation/services/voice_refs/quality.py:19-31` | 质量阈值全部模块常量硬编码（部分理由已注释），但 `short_margin`、`clip_ratio` 等属业务口径，后续调整需改代码 | `SHORT_MARGIN_SECONDS = 4.0` 等 | 收敛到 `voice_library` 配置段（需 config 契约 MINOR 变更），常量保留为默认值 |
| P3 | `workstation/services/voice_refs/recommend.py:82-93` | 所有引擎的 `cost` 完全相同（只与音域有关），`best` 实际只由固定顺序决定 → 「引擎建议」名不副实 | `cost = distance + abs(transpose)*w + residual` 与 engine 无关 | 引入引擎特性权重（如零样本对参考音色长度敏感），或在 UI 明确标注「引擎无差异，仅给移调建议」 |
| P3 | `workstation/services/svc/registry.py:149-164` | `list_engines` 串行 `await get_readiness()`；`yingmusic.probe()` 内含最多 60s 的 `--help` 子进程，`GET /api/svc/engines` 在首次或缓存过期时可能挂起数十秒 | `[await get_readiness(id) for id in ENGINE_IDS]` | `asyncio.gather` 并发探测，并对 `probe` 结果做单飞（in-flight 去重） |
| P3 | `workstation/services/duet_pipeline.py`（全文件） | duet 不发布任何事件（无 `_emit_event`），而 `song_pipeline` 每阶段都发 `task.updated`；前端只能轮询，两条流水线可观测性不一致 | 无 `publish` 调用 | 复用 `_emit_event` 发布 `duet.updated`（或在 `/api/audio-files` 之上补 SSE） |

## 三、亮点

1. **契约先行且可执行**：`voice-ref.schema.json` 在 `store.create_card/update_card/_import_one` 三处强制 `jsonschema.validate`，`additionalProperties:false` 真正生效；`import` 时对不合规音频重算 `pitch/quality/audio` 保证落盘自洽（`store.py:585-618`），这一点做得比多数项目扎实。
2. **写入安全基线到位**：音色卡「staging 目录 + `os.replace` 原子发布」（`store.py:347-388`）、`meta/index` 走 `write_json_atomic`（uuid 临时名）、卡片路径 `resolve()` 后 `is_relative_to(root)` 双检 + 显式拒绝符号链接（`store.py:129-159`）；`song_pipeline._write_metadata` 同样是 tmp + `os.replace`。
3. **zip 导入防护完整**：条目数上限、声明总大小上限、绝对路径/盘符/`..` 三重拒绝、`target == archive_path` 自覆盖检查、越界 resolve 复核（`store.py:477-512`）——是本次审查里防护最完整的一段。
4. **子进程不拼 shell**：三引擎、分离器、安装器全部 `create_subprocess_exec(*args)` / `subprocess.run(list)`，无 `shell=True`，参数注入面基本消除；Windows 统一带 `CREATE_NEW_PROCESS_GROUP`。
5. **与引擎无强耦合的就绪口径**：`manifest_reasons()` 把「缺失字段/venv 不可执行/权重缺失/版本不兼容」全部转成可读 `reasons[]` 而不抛异常，`_UnavailableEngine` 占位实现对前端极友好，符合 AGENTS §7.2 的降级要求。
6. **安装器整包路径合格**：`_prepare_staging` → 建 venv → `pip --no-index --find-links` → `write_manifest` → `_commit_staging`（target→backup→staging→target，失败回滚），且失败绝不写 `engine.json`；`extract_archive` 使用 `tarfile filter="data"` 拒绝穿越。
7. **duet 的产物自包含**：SVC 产物用 `shutil.move` 归入任务目录（不是 copy），天然避免中间产物堆积，`song_pipeline` 可直接借鉴。

## 四、未覆盖部分

1. **真实引擎运行期行为**：`engines/seed-vc`、`engines/yingmusic-svc`、`so-vits-svc` 未安装、权重未下载，所有 `--help` 预检、CLI 参数（`--semi-tone-shift`/`-cr`/`args_template`）仅按代码与文档推断，未实跑验证。相应条目中「真实 CLI 输出目录」类结论标注为推断。
2. **`tools/install_svc_engine.py` 的联网安装分支**：仅审查了 staging/venv/pip/原子提交/差分应用/回滚的核心路径，未逐行核对 git clone、HuggingFace 下载、`--mirror`、`require_signature`/minisign 验签实现（`enginepack` 签名路径涉及 `tools/` 其他模块），故「哈希/签名校验是否完整」「是否支持断点续传」只能确认到「未见 `disk_usage` 与断点续传实现」这一层。
3. **前端消费侧**：`frontend/` 中引擎安装进度、音色卡列表、A/B 播放的实际渲染与错误展示未在本次范围，未验证「事件字段与前端读取字段是否一一对应」。
4. **API 层完整鉴权/限流**：仅抽查 `api/svc.py`、`api/voice_refs.py`、`api/cover.py`、`api/duet.py` 的相关片段，未通读全部路由的请求体校验与并发限流策略。
5. **测试覆盖核对**：未运行 `pytest`，未核对上述问题是否已有对应用例（部分问题可能是「有意为之」的既有裁决，如 `abtest` 直调 `engine.infer`、sovits 不读 manifest），需 GN-004/人工裁决确认。
6. **性能实测**：事件循环阻塞（P1）的严重度按调用链静态推断（pyin 在 8–60s 音频上通常数百 ms 至数秒/文件，`_segment_stability` 最多 6 段 + `list_profiles` 全员扫描），未做实测计时。
