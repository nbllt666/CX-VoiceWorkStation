# 文档与代码一致性审查报告

- 审查范围：`README.md`、`AGENTS.md`、`current-note.md`、`contracts/README.md`、`DEPLOY-SEPARATION.md`、`.trae/documents/` 下 2026-11-28 的 8 篇与 2026-11-21 的 2 篇变更文档、`docs/操作教程-CX-VoiceWorkStation.html`
- 对照代码：`workstation/main.py` 路由注册、`workstation/api/*`、`workstation/music/draft_registry.py`、`workstation/protocols/tool_registry.py`、`frontend/src/app/{routing.ts,App.tsx}`、`frontend/src/pages/*`、`frontend/src/features/compose/*`、`desktop/*`、`contracts/*`
- 审查性质：**只读**。除本报告外未修改任何源码/文档；仅执行只读查询（`git status`/`git show`/目录与计数脚本/注册表计数）
- 审查日期：2026-11-28

---

## 一、结论摘要

1. **主体是"高保真文档"，不是"文档漂移项目"**。README 中可逐项核对的硬指标——22 命令、18 工具 / 3 prompts / 3 resources、`#/voices` 为 8 Tab 第 4 个、四个 audio-files category、`contracts/` 11 契约、`models_dir` 默认路径、voice-ref 8–60s/44.1k、`data/svc-results/<engine>_<uuid8>.wav`、8200–8210 端口自愈、退避 `[1,2,4,8]`、诊断包末 2000 行日志、安装管理器事件 200/日志 100——**全部与代码一致**（证据见 §五）。这批数字类断言没有一个是编造的。
2. **主要不一致集中在"最后一公里的登记与产物"**：契约 1.3.0 的变更注记漏登；README 的测试章节仍停在 2026-11-07 口径（747/147/13，实况 776/226/24），且其给出的全量 `pytest -q` 在当前工作树会得到 4 failed；桌面安装包仍是 2026-11-08 构建（21 命令时代），而 README 以当前能力呈现。这三条会让"按文档复核"的人得出与事实相反的结论。
3. **current-note 存在 1 处静默丢失**：2026-11-28 谱面轮次在变更文档中显式"登记"的两条已知限制（和弦拖动只移动单事件、空白草稿占位旋律固定首拍）没有进入 note 的"未闭合项"字段，而这两条恰是用户最容易踩到的行为限制。教程第 8 章反而写全了——即"用户文档比交接锚点更完整"，属反向倒挂。
4. **指标类断言的可核对性个体差异大**：`ui_fix_20261128/summary.json`、`ui_fix_20261121/summary.json` 两份 summary 支撑了大部分数字（含 not_executed 逐条登记），但"谱面/简谱"轮次**没有任何 summary 或 log**，只有 8 张 PNG，其"216 用例 / E2E 23"无法复核；且 current-note 同一轮次记为"E2E 24"，与文档自述的 23 冲突。
5. **未发现严格意义的"文档有代码无"**（即文档写了某个端点/命令/功能但代码里根本不存在）。最接近的两处是行为级偏差（`server.port` 建议对 `start.bat` 无效）与证据级失效（引用的 dist 文件已被后续构建删除），均已列出。

严重度统计：**P0 = 0，P1 = 4，P2 = 9，P3 = 3**（共 16 条）。

---

## 二、问题清单

> 说明：`file:line` 为当前工作树行号；"证据"列为可直接复核的命令输出或对应代码行。

### P1（高：会让复核者得到与事实相反的结论）

| # | 严重度 | 文档位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|-------------------|------|------|----------|
| 1 | P1 | `contracts/README.md:123-136` vs `contracts/command-protocol.schema.json:4-5` | 契约变更注记**只到 1.2.0**，缺 1.3.0（`set_bpm`，22 命令）的登记。`contracts/README.md` 是契约的版本化载体（rules-3 §六要求「版本号/变更内容/变更原因/影响范围」四字段），1.3.0 变更没有落在这里，只散落在 `AGENTS.md:208-209` 与变更文档中 | 契约文件：`"x-version": "1.3.0"`、`x-changelog` 首段即「MINOR 1.3.0（2026-11-28）：新增 set_bpm」；命令枚举 `command-protocol.schema.json:32-39` 为 22 项；而 `contracts/README.md` 全文 grep `1.3.0`/`set_bpm` **0 命中**。`AGENTS.md:136` 明确「契约变更走 s0601…`contracts/README.md` 为冻结说明」 | 在 `contracts/README.md` 尾部追加「变更注记（2026-11-28，s0601）」1.3.0 段（版本号/原因/影响/回滚），与 1.1.0、1.2.0 同格式；`tools/verify_migration.py` 的 `CONTRACT_APPEND_ONLY` 已保证"仅尾部追加"可校验，追加后无需改校验 |
| 2 | P1 | `README.md:240-252` | README「测试」章节给出的指标与当前实况脱节，且其给出的全量命令**在当前工作树不能复现 PASS**：README 称「交付 venv 3.13 后端 747 passed / 2 skipped、前端 147 tests、E2E 13 passed、Mock 147」（2026-11-07 口径），实况为后端 776 passed / 1 skipped / 4 failed、前端 226 用例、E2E 24；README 未标注 4 failed 的环境前提 | README:251 原文为 747/147/13；`AGENTS.md:309` 与 `.trae/documents/20261128_模块4_走带BPM统一与成品试听.md:113-116` 为 776/226/24；4 failed 的根因实体存在：仓库根 `config.json`（gitignored，mtime `2026-11-28 14:42:02`）把 `svc.data_root`/`music.songs_dir`/`projects.data_dir`/`voice_library.data_dir` 指向 `%APPDATA%\CX-VoiceWorkStation`，与测试的仓库默认路径期望不符（`.trae/documents/test_reports/ui_fix_20261128/summary.json:390-392`） | ① README 指标改为"最新一轮（2026-11-28）"并把历史数字标注为历史；② 增一句环境前提：「仓库根存在 `config.json` 时，路径类断言会失败，跑测试前请移除或临时改名」；③ 更彻底的做法是让 `tests/` 用 `conftest.py` 强制忽略仓库根 `config.json`（另见 10_tests.md P2-11） |
| 3 | P1 | `README.md:134-157`（分发/桌面章节） | README 以"当前能力"呈现 Windows/Linux 桌面产物，但 `desktop/dist/` 下的安装包全部是 **2026-11-08** 构建，不含此后落地的 22 命令（`rename_track` / `set_bpm`）、简谱视图、成品试听、走带 BPM 写回、刷新恢复草稿等前端能力；README **未标注产物版本与"安装包未用当前代码重建"** | `desktop/dist/`：`CX-VoiceWorkStation-Setup-0.1.0-x64.exe`（2026-11-08 10:18）、`...portable-x64.exe`（11-08 10:18）、`amd64.deb`（11-08 10:22）、`x86_64.AppImage`（11-08 10:21）；`frontend/build-info.json:14-17` 为 `2026-11-28T19:32`、`commit 9ddf360…`、`dirty: true`、`dirty_entries: 105`；"安装包仍为 2026-11-08 构建"在 `.trae/documents/test_reports/ui_fix_20261128/summary.json:657-662`（`not_executed`）与 `current-note.md:206/227/237` 已登记，但 README:252 的"未实跑项"清单未收录 | 在 README「分发」两小节各加一行：「本仓 `desktop/dist/` 现有产物为 2026-11-08 构建，不含 2026-11-28 的作曲界面变更；需要时须重跑 `npm run dist`」；并把该项补进 README:252 的"未实跑项"清单 |
| 4 | P1 | `current-note.md:263-271`（谱面/低音谱表/简谱交接） | note 的「未闭合项」字段**静默丢失两条已经登记的限制**：变更文档 5.3 明确"登记"的 O-5（同拍合并的伴奏和弦拖动只移动被点中事件，可能把和弦拖成单音）与 O-6（空白草稿占位旋律首次插入固定落在第 0/1 拍，不接受点击拍位）完全没有进入 note；note 只写了简谱记谱范围、不参与导出、打击乐「×」、后端编排八度四项 | 变更文档原文：`.trae/documents/20261128_模块4_谱面点选与低音谱表及简谱.md:116`（和弦拖动只移动单事件）、`:117`（占位旋律固定第 0 拍，界面第 1 拍）、`:129-130`（O-6/O-5 处置结论=「登记」）；`current-note.md:267` 的「未闭合项」仅 3 句，两项均无。对照侧证：教程第 8 章「已知限制与数据说明」已写明这两条（用户侧可见） | 在 `current-note.md:267` 补两条未闭合项（含"到轨道面板重建和弦"的绕行方式与"插入后可拖动"的绕行方式），标注来源为 change-doc 5.3 O-5/O-6；后续 review 时把"变更文档 5.3 登记项 ⊆ note 未闭合项"作为闭合判据 |

### P2（中：过期章节、可核对性、行为偏差）

| # | 严重度 | 文档位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|-------------------|------|------|----------|
| 5 | P2 | `AGENTS.md:48` vs `AGENTS.md:208` | 同一文件内命令计数自相矛盾：§三「契约要点速查」写「**21 命令**（1.1.0 新增 `rename_track`）」，§十三写「1.3.0…**第 22 命令** `set_bpm`」。§3.2 未加"已被 §十三 取代"的注记，读 §3.2 的人/agent 会得到 21 | `draft_registry.py:115-129` 的 `_COMMANDS`/`_EDIT_COMMANDS` 含 `rename_track` 与 `set_bpm`；`tool_registry._COMMAND_ENUM` 实测 22；契约枚举 `command-protocol.schema.json:32-39` 22 项 | 把 §3.2 该行改为「22 命令…（1.1.0 `rename_track`、1.3.0 `set_bpm`）」，或加脚注「本行计数以 §十三 为准」；同类"冻结的 20 命令"表述（`:156`）已在 `:162` 显式标注为当时事实，保持一致做法 |
| 6 | P2 | `README.md`（全文）与 `README.md:256-267` | 4.4 MB 图文教程 `docs/操作教程-CX-VoiceWorkStation.html`（28 张实拍图）**在 README 中零引用**，`§目录` 也不含 `docs/`、`tests/`、`start*.bat`、`config.default.json`。README 是 rules-5 定义的"用户向入口锚点"，而唯一面向真实用户的操作手册从这里不可达 | README 全文 grep `教程`、`docs/` **0 命中**；教程实测存在：4,399,047 B、`<img src="data:image/png;base64,` 28 处、`figure class="shot"` 28 处（与变更文档"28 图重建，4.20 MB"一致） | README「能力」或「启动」后加一行：「完整图文操作教程：`docs/操作教程-CX-VoiceWorkStation.html`（单文件，双击即看）」；`§目录` 补 `docs/`、`tests/` |
| 7 | P2 | `README.md:223` vs `start.bat:33` | 故障排查建议「端口被占用…或修改 `server.port`」，但生产启动脚本**硬编码** `--port 8200`，会覆盖 `config.server.port` 与环境变量 `CXO_VWS_PORT`；按文档操作无效（只有 `CXO_VWS_PORT`/config 对 `python -m workstation.main` 路径有效） | `README.md:223`：「…或修改 `server.port` / `desktop.port_range` / compose 端口映射」；`start.bat:33`：`%PYTHON_EXE% -m uvicorn workstation.main:app --host 127.0.0.1 --port 8200 --workers 1`；`workstation/main.py:186-198` 的 `main()` 才读 `settings.server.port` | 二选一：把 `start.bat` 改为 `python -m workstation.main`（遵循配置），或在 README 该行注明「`start.bat` 固定 8200；改端口请用 `CXO_VWS_PORT` + `python -m workstation.main` 或直接编辑 `start.bat`」 |
| 8 | P2 | `.trae/documents/20261128_模块3_轨道重命名命令.md:187`、`:148` | 同一轮次的两处数字/证据不自洽：①第二轮验证记「`npm run test` → **31 文件 / 174 用例**」，而 `summary.json` 同轮记「32 files / 176 tests」；②引用 `frontend/dist/assets/index-CReLDV9I.js` 作为"dist 含 `rename_track`"的实体证据，该文件**已被后续构建删除**，现 dist 无此文件，证据不可复核 | ① `summary.json:157-161`（round_2 `frontend_unit`: "32 files / 176 tests"）vs 文档 `:187`（"31 文件 / 174 用例"）；② `git status` 显示 ` D frontend/dist/assets/index-CReLDV9I.js`，现行 `frontend/build-info.json:39-46` 列的是 `index-1NUlcaP9.js`/`index-CxsWAiZB.js` | 统一以 summary 为准回改文档数字；dist 类证据改为"命令 + build-info 指纹"（`dist_fingerprint`）而非易失的 hash 文件名 |
| 9 | P2 | `.trae/documents/20261128_模块4_谱面点选与低音谱表及简谱.md:98-99`、`:108`；`current-note.md:269` | 该轮次"38 文件 / 216 用例 / E2E 23"**没有 summary.json 或 log 支撑**（同目录 `compose_fix_20261128/` 只有 8 张 PNG）；同时 `current-note.md:269` 把同一轮 E2E 记为 **24**，与文档自述「23 passed（原 22 + 新增简谱 1）」冲突。用例数 216 与"193 → 216 → 226"的演进链条本身自洽（当前实测 39 文件/226 用例），但"23 vs 24"二选一必错 | `Get-ChildItem .trae/documents/test_reports/compose_fix_20261128` → 仅 `01`–`08` 共 8 个 png；各 spec 的 `test(` 计数合计 24（`compose-jianpu.spec.ts` 仅 1 个）；`current-note.md:269`「E2E 24」vs 文档 `:99`「23 passed」 | 补 `compose_fix_20261128/summary.json`（含 typecheck/unit/e2e/build/offline 与 not_executed）；把 note 与文档的 E2E 数字对齐（按各 spec 实测合计为 24，则文档"23"应更正为"24"，并说明新增了哪一条） |
| 10 | P2 | `.gitignore:54` 与 2026-11-28 各变更文档的"证据"节（例：`.trae/documents/20261128_模块4_走带BPM统一与成品试听.md:118-121`） | 截图被 `.gitignore` 忽略（`AGENTS.md:229` 声明为有意为之），但多篇 2026-11-28 文档把 **PNG 作为唯一证据**：真实后端 BPM 同步、成品试听切换、布局实测、布局迁移四条结论的证据列只有 png，无可机读的 json/log。协作者克隆后无法核对，只能采信自述 | `.gitignore:54`：`.trae/documents/test_reports/**/*.png`；文档 `:118`「`bpm-master-1080.png`；`consoleErrors=[]`」、`:119`（成品试听）、`:121`（布局迁移）均为 png-only；对照：同轮 layout 另有 `layout-measure.json` 可复核 | 每条 png-only 结论补一份文本证据（探针输出的 JSON：version 变化、拍位、`consoleErrors`、要素尺寸），与 png 并列入库；或在文档中显式标注"该结论仅有本地截图，克隆环境不可复核" |
| 11 | P2 | `current-note.md:288-295`（终态处理）、`:3-15`（顶部交接七字段） | 结构性问题：①「终态处理」自称"当前状态以「交付前最终交接」为准"（指向 2026-11-07 块），但它后面还有 2026-11-28 的 4 个交接块（`:302-309` 等），实际"当前状态"在文件末尾，锚点自指错误；②文件开头的「交接七字段（2026-11-01）」仍是最旧状态（T1–T15/S6 待 [V]），新读者按头部判断会认为项目停在 2026-11-01 | `current-note.md:292`：「当前状态以「交付前最终交接」为准」；同一文件 `:302` 之后仍有「走带 BPM 统一…交接（2026-11-28 18:30）」；`:3` 标题为「交接七字段（2026-11-01）」且 `:9`「S6 未闭合（待 [V]）」 | 把「当前状态」统一收敛到文件末尾一节（或顶部加"最新交接块见 §<末节标题>"指针），其余历史块明确标注「历史」；「终态处理」改为只声明归档范围，不再声称"当前状态" |
| 12 | P2 | `frontend/build-info.json:14-17`；`AGENTS.md:160-218`（§九–§十三）、`README.md:9` | 2026-11-28 全部成果未纳入版本控制：105 项脏改动（含新增未跟踪的 `JianpuScore.tsx`/`staffLayout.ts`/`auditionStore.ts`/`docs/` 教程/8 篇变更文档），而 HEAD 仍是 `9ddf360`（21 命令 / 契约 1.1.0）。文档以"已闭合/可交付/回归实跑"表述全部能力，但 clone 得到的仓库缺 2026-11-28 的任何一项。部分块已披露（`current-note.md:229`、`:271` 的"未提交"说明），README/AGENTS 未披露 | `frontend/build-info.json`：`"dirty": true`、`"dirty_entries": 105`；`git status --short` 108 行；`git show HEAD:contracts/command-protocol.schema.json` → `1.1.0`，`git show HEAD:README.md` → 「21 命令草稿总线（含轨道重命名）」 | 交付前完成提交（或按 change-doc 分多 commit）；在 AGENTS §十三 末尾与 README 顶部状态行标注"当前声明对应工作树提交 `<sha>`"；`build-info.json` 的 `dirty` 字段可作为交付闸门（dirty=true 时不得声明"已交付"） |
| 13 | P2 | `.trae/documents/20261128_模块3_轨道重命名命令.md:179` | 文档互引错误：第二轮写「`AGENTS.md` **§九** 同步」，实际 1.2.0/`melody_name` 落在 `AGENTS.md` **§十**（§九 只记 1.1.0） | `AGENTS.md:160-168` 为 §九（1.1.0 + 21 命令）；`AGENTS.md:171-182` 为 §十（1.2.0 + score 2.1.0 `melody_name`） | 改为「§十」；建议变更文档引用 AGENTS 小节时使用小节标题而非序号（序号会随插入漂移） |

### P3（低：注释级/清单级遗漏）

| # | 严重度 | 文档位置 file:line | 问题 | 证据 | 修复建议 |
|---|--------|-------------------|------|------|----------|
| 14 | P3 | `workstation/main.py:1-16`（模块 docstring） | 代码内的"端点清单"docstring 已过期：只列 music/sovits-svc/svc/audio-uploads/audio-files/voice-refs/cxfc/cover，未列 `/api/projects`、`/api/events`（SSE）、`/api/protocols/status`、`/api/settings/status`、`/api/music/{songs,drafts}/{id}/export`，与 `main.py:103-146` 的实际注册不符 | `main.py:111-116` 导入并 `:134-140` 注册 `exports`/`events`/`projects`/`voice_refs`；docstring `:5-12` 无上述条目 | 补齐 docstring 端点清单，或改为"以 `create_app()` 注册为准"一句指针 |
| 15 | P3 | `contracts/README.md:1-3`、`:28-36` | 契约目录的"目录级 README"首部仍写「已冻结（2026-07-24）」「本目录 5 契约文件」「command-protocol 1.0.0 / 20 命令」，而实际为 11 契约文件 + README、命令协议 1.3.0。`AGENTS.md:136` 已声明"README 为历史冻结说明"，但 README 自身无该指路 | `contracts/` 实测：9 个 `.schema.json` + 2 个 `.pyi` + `README.md`；`contracts/README.md:32-36` 表内版本为 2.0.0/1.0.0/1.0.0/—/1.1.0 | 在 `contracts/README.md` 顶部（第 1-3 行区域）加一行：「当前契约清单与版本以 `AGENTS.md §7.4` 与各文件 `x-version` 为准；本文 §1–§9 为 2026-07-24 冻结态历史」 |
| 16 | P3 | `README.md:229-249`（测试命令） | 遗漏一条已存在且被 2026-11-21 变更文档用作主证据的脚本：`desktop/scripts/test-ui-load-retry.js`（`npm run test:ui-retry`，5 断言，支撑首帧失败重试修复），README 只列 `test:e2e` 与 `test:updater` | `desktop/package.json` 有 `"test:ui-retry": "node scripts/test-ui-load-retry.js"`；`.trae/documents/test_reports/ui_fix_20261121/summary.json:19`（"5 passed"）；README:244 仅 `npm run test:e2e && npm run test:updater` | 在 README:244 追加 `&& npm run test:ui-retry` |

---

## 三、"文档有代码无"清单

> 逐项核对了 README 中出现的全部端点、页面、命令、脚本、默认值与常量。**结论：未发现"文档声明存在、代码中完全不存在"的功能或端点。**

以下 3 条是最接近的偏差，均已在 §二 立项，此处仅归档判定依据：

| 文档声明 | 核对结论 | 归类 |
|---------|---------|------|
| `README.md:223`「修改 `server.port`」可解决端口占用 | 配置项存在（`config.default.json:4` `"port": 8200`；`config.py:252` `CXO_VWS_PORT`），但 `start.bat:33` 硬编码 `--port 8200` 使该建议在推荐启动路径上失效 | 行为级偏差（P2-7） |
| `.trae/documents/20261128_模块3_轨道重命名命令.md:148`「生产包含 `frontend/dist/assets/index-CReLDV9I.js`，其中 `rename_track` 出现 1 次」 | 文件已不存在（被后续 3 次前端构建替换），当前生产包为 `index-CxsWAiZB.js`；"生产含 rename_track 构造器"这一事实仍成立，但引用路径失效 | 证据失效（P2-8） |
| `.trae/documents/20261128_模块4_谱面点选与低音谱表及简谱.md:98-99`「38 文件 / 216 用例 / E2E 23」 | 216/23 无法复核（无 summary/log）；当前实测 39 文件/226 用例/24 E2E | 证据缺失 + 数字冲突（P2-9） |

已核对**通过**（文档有、代码也有，逐项一致）的代表项：`GET|POST /api/voice-refs`、`GET|DELETE /api/voice-refs/{id}`、`GET /api/voice-refs/{id}/preview`、`GET /api/voice-refs/{id}/export`、`POST /api/voice-refs/import`、`POST /api/voice-refs/{id}/ab`（`workstation/api/voice_refs.py:89-229`）；`POST|GET /api/svc/engines/{id}/install`（`api/svc.py:131,157`）；`POST /api/audio-uploads`（`api/audio_uploads.py:36`）；`/tools /skills /call`（`api/cxfc_plugin.py:49,56,74`）；`/mcp` 三动词（`mcp/http_router.py:194,261,287`）；`/health`（`main.py:148`）；`#/voices`（`app/routing.ts:1-10`，索引 3）；导出 wav/midi/musicxml/mp3（`api/exports.py:37-44`）；教程 28 图（HTML 内 28 个 base64 `<img>`）。

---

## 四、"代码有文档无"清单

> 判定口径：代码/产物中存在、且属于 README（用户向）或 AGENTS（代理向）应披露层级的条目，在两份锚点中均无记载。

| # | 代码/产物位置 | 内容 | 文档缺口 | 建议 |
|---|--------------|------|---------|------|
| 1 | `frontend/src/features/compose/JianpuScore.tsx`；`AGENTS.md:201`（§十二 有记载） | 可编辑简谱视图（点选/插入/拖动改拍位/上下拖动改八度/歌词，视图记忆键 `vws.score.view`） | **README 完全没有"简谱"二字**（grep 0 命中），而它是本轮用户可见的主功能 | README「能力·作曲」条目补「五线谱 / 简谱双视图切换（简谱可编辑，暂不参与导出）」 |
| 2 | `frontend/src/features/compose/lastDraft.ts` + `useRestoreLastDraft.ts`（`AGENTS.md:188`） | 刷新/重开自动恢复上次草稿（localStorage `vws.compose.lastDraft.v1`） | README 未提"刷新恢复" | README「能力·作曲」补一句；并与"已知限制：清站点数据后不恢复"配对 |
| 3 | `workstation/api/music.py:203`、`api/exports.py`、`events/sse.py:59`、`api/projects.py:96-382`、`api/protocol_status.py:116,145` | `DELETE /api/music/songs/{id}`、`/api/music/{songs,drafts}/{id}/export`、`GET /api/events`(SSE)、`/api/projects` CRUD+assets+mixdown、`/api/protocols/status`、`/api/settings/status` | README 只在"音色库"一节给出完整端点表，其余端点仅以能力描述带过（`/api/events`、`/api/protocols/status`、`/api/settings/status` 全无出现） | README 增设"端点总览"折叠表（或直接指向 `/docs` OpenAPI），至少补 SSE 与 projects |
| 4 | `frontend/src/features/compose/music/scoreGuards.ts`（`AGENTS.md:189`） | 主旋律末音符守卫（`isLastMelodyNote`）与提示「主旋律至少保留一个音符」 | README 未提；教程第 3 章有 | README「已知限制/行为」补一句 |
| 5 | `workstation/music/draft_registry.py:750`、`contracts/score-v2.schema.json`（2.1.0） | 草稿 BPM 写回（`set_bpm`）、主旋律可改名（`melody_name`） | README:9 有"22 命令（含轨道重命名与草稿 BPM 写回）"✅，但"主旋律可改名"无 | 可选：README 能力行补"，主旋律可自定义名称" |
| 6 | `frontend/src/app/layout/preset.ts:35-62`、`layoutStorage.ts:8` | 面板尺寸按停靠区高度分配（时间线 110–300 / 任务 140–190）、旧布局一次性重置（`LAYOUT_SCHEMA_VERSION` 2） | README 未提；`AGENTS.md:212-213` 已记 | 属升级行为，建议 README「故障排查」加一行"升级后布局被重置并提示，属预期" |
| 7 | `desktop/scripts/test-ui-load-retry.js`、`measure-packaged-boot.ps1`、`test-packaged-boot.ps1` | 首帧重试单测、打包态冷启动计时 | README:244 只列两个脚本 | 见 P3-16 |
| 8 | `desktop/lib/blockmap.js`、`desktop/scripts/make-blockmap-diff.js` | blockmap 块级差分（README:149-150 已记 ✅） | — | 无需动作（列出以示该维度已核对） |

---

## 五、亮点

1. **数字类断言可逐项复核且全部命中**：`tool_registry._COMMAND_ENUM` = 22（README:9「22 命令」）；`_TOOL_NAMES` = 18、`_PROMPT_DEFINITIONS` = 3、`_RESOURCE_DEFINITIONS` = 3（README:16/181）；`_CORE_TOOL_DEFINITIONS` = 6（README:173「默认 core 6」）；`protocol_status.audio_category_dirs()` = songs/svc-results/duet/projects（README:14）；`contracts/` = 9 schema + 2 pyi（README:259「11 份契约 + README」）；`contracts/workstation-config.schema.json` 1.2.0、`svc-engine-manifest` 1.0.0、`enginepack-lock` 1.0.0、`voice-ref` 1.0.0（README:56、102）；`config.default.json` 的 `sovits_svc.models_dir` / `music.diffsinger_dir` / `audio_edit.ffmpeg_path` 与 README:200-203 逐字一致；voice-ref 8–60s、44100（`services/voice_refs/analyze.py:75-76,35`）；`svc-results/<engine>_<uuid8>.wav`（`svc/seedvc.py:522`、`svc/yingmusic.py:563`）；安装管理器事件 200 / 日志 100（`svc/install_manager.py:44-45`）与 `AGENTS.md:154` 一致。
2. **测试资产数量与实际测试文件严格对上**：README/AGENTS 声称的"39 文件 / 226 用例"与实测一致——`frontend/src/**/*.test.ts(x)` = **39 个文件**、文件内 `it/test` 计数 = **226**；`frontend/e2e/*.spec.ts` 的 `test(` 计数 = **24**，与 `AGENTS.md:309`「E2E 24」一致；`MANIFEST.sha256` = **18480** 行、`checksums.sha256` = **92** 行，与多篇文档的"MANIFEST 18480 / checksums 92"精确一致；90.4→90 的 BPM 探针、`layout-measure.json` 的 389/300/189 与文档一致。
3. **"未实跑项不记 PASS" 的纪律真实落地**：`ui_fix_20261121/summary.json` 明确记录了 2 组 **超出阈值** 的冷启动样本（median 3034 / 3776 ms）并附原因与复跑结论，没有把它洗成"平均值达标"；`ui_fix_20261128/summary.json:390-392` 对全量 pytest 明确写 `"result": "PARTIAL"` + 4 failed 归因；`svc_dist_20261107` 的 `not_executed` 与 README:252 逐条对应。这是同类项目里罕见的诚实体例。
4. **用户级已知限制写全了**：任务点名的三条限制（简谱不支持附点/延音线、伴奏和弦拖动只移动单事件、空白草稿占位旋律固定第 1 拍）在 `docs/操作教程-CX-VoiceWorkStation.html` 第 8 章「已知限制与数据说明」中**全部明示**，连绕行方式（"插入后可拖动"、"需整体移动请到轨道面板重建和弦"）与口径差异（"界面显示为第 1 拍"）都写了；教程还主动声明"引擎/模型未就绪、按钮置灰是真实状态而非故障"。缺口只在 README 层（见 §四-1）。
5. **变更文档的可执行性高**：8 篇 2026-11-28 文档全部带 YAML frontmatter（`timestamp`/`issue_id`/`status`/`related_files`/`affected_modules`）、"问题现象–根因–方案对比（A/B/C）–风险评估–实现步骤–验证证据–未闭合项–回滚方案"结构，且 `related_files` 中的代码路径经脚本核对**全部存在**（唯一失效项是已被删除的 dist 产物，见 P2-8）；`AGENTS.md §十/§十一` 的 i18n 键、"不得在 effect cleanup 取消请求"等实现约束，与 `useRestoreLastDraft.ts` 的实现一致。
6. **`DEPLOY-SEPARATION.md` 的代码级断言全部成立**：`VocalSeparator._subprocess_env()`（`services/vocal_separator.py:151-156`）确实把 `tools/ffmpeg/bin` 前置进子进程 PATH；`tools/audiosep_runner.py` 存在；`engines/{demucs,AudioSep}` 存在且与 `AGENTS.md:85` 记载一致。
7. **默认值与安全口径与代码一致**：`enginepack.require_signature=true`（`config.default.json:153`，README:89/212 的 fail-closed 描述成立）；`cxfc.tool_scope` 默认 `core`、`mcp.tool_scope` 默认 `full`（`config.default.json:73,96`，与 README:173 的"默认 core 6 / full 18"一致）；桌面退避 `[1,2,4,8]`（`desktop/lib/config.js:12`）与 README:147 一致；端口范围 `[8200,8210]`（`config.js:91`）一致；诊断包 `logger.tail(2000)`（`desktop/lib/diagnostics.js:184`）与 README:148 一致。
