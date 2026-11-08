# 引擎在线安装、桌面秒开、曲库 409 与作曲工作区重做 Spec

> change-id: `fix-engine-install-library-conflict-compose-ui`
> 状态：已批准并交付（2026-11-08；未闭合项见 checklist D1/D5/E 与 `test_reports/ui_fix_20261108/summary.json`）

## Why

1. **模型页只能看不能装**：`ModelsPage` 仅展示 readiness/`install_hint`，用户必须复制命令行去终端安装；Seed-VC / YingMusic 的安装脚本已支持 `--json-events`，缺的是从界面触发与进度回传。
2. **桌面启动不直达主界面**：Electron 先加载本地 `renderer/index.html` 状态页，等后端 READY 后才 `loadURL(/ui/)`；用户看到的是状态页而非作曲界面，冷启动明显超过 3 秒。
3. **曲库全部 409**：`data/songs` 中有 86 条迁移基线的「测试歌」，`metadata.status` 为 **84 条 running + 2 条 pending**，但进程内没有对应任务；`DELETE /api/music/songs/{id}` 一律返回 409，前端把所有行标成「任务进行中，不可删除」。
4. **作曲页操作逻辑混乱**：全局 `TopBar` 承载工程名与一组**无点击行为**的播放按钮，真正的 `TransportBar` 藏在 `ScorePanel` 内部；谱面虽有基础选择/拖动/加音符/歌词编辑，但缺少删除、时值调整、快捷键、播放中保护与 409 处理；轨道、检查器、时间线无统一选择与播放光标。人类裁决「直接重做这个部分」。

## What Changes

- **模型页引擎安装**：新增 `POST /api/svc/engines/{id}/install` 与 `GET /api/svc/engines/{id}/install`；UI 提供「下载/安装」按钮、步骤进度、错误信息与完成后自动刷新 readiness。
- **桌面启动直达主界面**：窗口在端口开始监听后立即加载 `/ui/`；后端非关键启动项（CXFC 注册/心跳）改为后台任务；目标为**启动到主界面可见 ≤ 3s**；超时才保留状态页作为兜底。
- **曲库 stale 任务修复**：服务启动后读取歌曲时，把「磁盘状态 running/pending 且进程内无任务」归一为 `failed`（保留 stage；**不重写迁移基线文件**），使删除恢复；仅真实运行任务返回 409。
- **作曲工作区整体重做**：按统一交互模型重做作曲页（保留后端 20 命令/歌谱契约，不改接口）——单一 transport 状态、统一选择模型、谱面编辑（增删/拖拽/时值/歌词/撤销）、播放与光标同步、轨道/编排操作、默认布局与紧凑布局；全局 `TopBar` 只保留品牌与全局入口。
- 不新增账号、鉴权、云服务；不把引擎代码/权重纳入仓库。

## Impact

- **Affected specs**：`add-seedvc-yingmusic-engines-and-desktop-distribution`（引擎安装/桌面启动/曲库行为）、`port-vws-with-daw-frontend-and-mcp`（前端布局与 transport）。
- **Affected code**：
  - 后端：`workstation/api/svc.py`、新增 `workstation/services/svc/install_manager.py`、`workstation/services/song_pipeline.py`、`workstation/main.py`（启动顺序）
  - 前端：`src/pages/ModelsPage.tsx`、`src/pages/ComposePage.tsx`（紧凑布局）、`src/features/library/SongLibrary.tsx`、`src/api/svc.ts`、`src/api/queries.ts`、`src/app/TopBar.tsx`、`src/app/App.tsx`、`src/app/layout/Workspace.tsx`、`src/app/layout/preset.ts`、`src/app/layout/layoutStorage.ts`、`src/app/panels/{ScorePanel,TracksPanel,InspectorPanel,TaskPanel}.tsx`、`src/features/compose/{StaffScore,TrackEditor,TransportBar,ComposeToolbar}.tsx`、`src/features/compose/music/{playback,commands,scoreLayout}.ts`、`src/features/timeline/*`、`src/stores/{composerStore,uiStore,taskStore}.ts`、`src/i18n/{zh-CN,en-US}.ts`
  - 桌面：`desktop/main.js`、`desktop/lib/backend.js`、`desktop/e2e/desktop.spec.ts`
  - 测试：`tests/test_svc_install_api.py`（新）、`tests/test_svc_api.py`、`tests/test_song_pipeline.py`、`tests/test_music_api.py`、前端 vitest/E2E
- **契约**：不新增/修改 `contracts/` 文件；安装接口沿用现有 `/api/svc` 错误码风格。若最终需要新增错误码，走 s0601 并单独报告。

## ADDED Requirements

### Requirement: 模型页在线安装引擎

系统 SHALL 允许在模型页对 `seedvc` / `yingmusic` 触发在线安装，并展示安装进度与结果；`sovits_svc` 为内置引擎，不提供安装按钮。

#### Scenario: 触发安装
- **WHEN** 用户点击某零样本引擎的「下载/安装」
- **THEN** 后端创建安装任务并返回 `task_id`；重复触发同一引擎返回 **200 + 同一 task_id**（复用运行中任务），不并发启动第二个子进程

#### Scenario: 进度与完成
- **WHEN** 前端轮询安装状态
- **THEN** 返回 `status`（`idle|running|succeeded|failed`）、步骤事件、日志尾部与 `exit_code`；成功后引擎 `ready` 变为 `true`（或给出明确未就绪原因）；`failed/succeeded/idle` 后再次 POST 视为重新安装并返回新 `task_id`，仅 `running` 复用

#### Scenario: 失败可读
- **WHEN** clone/pip/权重下载失败
- **THEN** `status=failed`、`exit_code!=0`、错误摘要可读；不写 `engine.json`、不出现假 ready

#### Scenario: 内置引擎不可安装
- **WHEN** 请求 `POST /api/svc/engines/sovits_svc/install` 或未知引擎
- **THEN** 返回 400 可读错误，不启动子进程

### Requirement: 桌面启动 3 秒内显示主界面

桌面壳 SHALL 在启动后 3 秒内把主窗口导航到 `/ui/` 并可见；后端未就绪时显示可读启动态，但不得长期停留在状态页。

#### Scenario: 冷启动
- **WHEN** 双击桌面安装版/开发态启动（测量时跳过首启向导，`CXO_VWS_DESKTOP_SKIP_SETUP=1`）
- **THEN** 起点 = Electron spawn 时间戳，终点 = 主窗口 URL 为 `/ui/`、`did-finish-load` 且 `isVisible()=true`；连续 3 次冷启动中位数 ≤3.0s 且单次 ≤3.3s；实现前先记录基线，若基线已稳定达标则只补计时断言、不改启动顺序

#### Scenario: 后端较慢
- **WHEN** 后端 > 3s 仍未监听
- **THEN** 继续显示启动状态（端口/阶段可读），端口一就绪立即切换 `/ui/`，不得等完整 READY 才导航

### Requirement: 曲库 stale running 自动收敛

服务启动后读取/列表歌曲时，SHALL 将「磁盘 metadata 为 `pending/running` 且当前进程无对应任务」的对外状态归一为 `failed`（错误「服务重启，任务已中断」），之后删除不再返回 409。归一为**读时映射，不重写迁移基线文件**；不得阻塞桌面 3 秒启动目标。服务固定单 worker；若检测到 `workers>1` 则跳过归一并告警，避免误删其他 worker 的真实任务。

#### Scenario: 重启后删除
- **WHEN** 磁盘存在 `status=running` 的历史歌曲，服务启动后用户删除
- **THEN** 列表显示 `failed`，删除返回 200 并移除目录；不得再把历史任务当成运行中

#### Scenario: 真实运行任务
- **WHEN** 当前进程确有该歌曲的后台任务在跑
- **THEN** 删除仍返回 409，行为不变

### Requirement: 作曲工作区重做（统一交互模型）

作曲页 SHALL 按以下统一模型重做，保留既有歌谱/20 命令契约与后端接口。

#### 状态与选择
- 单一 `transport` 共享状态（provider/store）；`ComposeToolbar`、`ScorePanel`、`StaffScore`、`AudioTimelinePanel` 消费同一实例。
- 统一选择模型：`{trackId, noteIndex|chordIndex}` 存于 composer store；轨道、谱面、检查器、时间线高亮同一选择；`Esc` 清空。
- 编辑命令统一经 `useComposerCommands`；成功后以服务端快照/version 为准，不本地猜测；失败保留原状态并显示可读错误。

#### 谱面编辑
- 在谱面空白处点击按当前节拍吸附新增音符（音高由纵向位置决定）；选中后可拖动改变时间/音高。
- 提供时值调整（1/16–全音符）、歌词编辑、删除（Delete/Backspace）、撤销/重做（Ctrl+Z / Ctrl+Shift+Z 或 Ctrl+Y）。
- 播放中禁用破坏性编辑（新增/删除/拖动/时值），允许选择与定位；停止后恢复。
- 编辑冲突（409）提示「草稿已被更新」，提供刷新/放弃本地两种选择，不静默丢失。

#### 播放与光标
- `Space` 播放/暂停；停止回到循环起点（无循环则 0）；循环开关与区间可设。
- 点击标尺/时间线定位播放头；`ComposeToolbar`、`StaffScore` 光标、时间线播放头同步。
- BPM 修改在停止状态立即生效，播放中提示停止后生效；播放错误可读并自动停止。
- 播放时谱面自动跟随（可关闭）。

#### 轨道与编排
- 轨道列表支持选择/新增/删除/重命名；删除需确认；至少保留 1 条旋律轨。
- 每条轨道可设乐器、音量、声像、静音/独奏；编排（arrange）对 auto 轨生成 events，manual 轨禁用并说明原因。
- 轨道选择与谱面/检查器联动；新增/删除后选择回退到最近有效项。

#### 布局
- `ComposeToolbar` 在 dockview 与 `ComposePage` 紧凑布局顶部常驻；`TopBar` 仅保留品牌/健康/主题/语言/命令。
- 默认预设：左轨道、中谱面+时间线、右检查器、下任务/校验；支持面板显示/隐藏与一键重置。
- 紧凑布局用 Tab 在轨道/谱面/时间线/检查器/任务间切换，工具栏与走带始终可见。
- 布局持久化失败时回到默认预设并提示，不出现空白工作区。

#### Scenario: 核心编辑闭环
- **WHEN** 用户点击谱面新增音符 → 拖动改音高/时间 → 改时值/歌词 → 撤销 → 重做 → 删除
- **THEN** 每步命令成功、UI 与服务端 version 一致，撤销/重做栈正确，错误时不破坏现有草稿

#### Scenario: 播放同步
- **WHEN** 用户按 Space 播放并在标尺定位
- **THEN** 走带按钮、谱面光标、时间线播放头同步；停止回到循环起点；播放中编辑按钮禁用

#### Scenario: 轨道联动
- **WHEN** 用户选择轨道/新增轨道/删除轨道/切换静音
- **THEN** 谱面与检查器同步显示该轨道；删除需确认且保留至少一条旋律轨

## MODIFIED Requirements

### Requirement: 曲库删除 409 语义
仅当当前进程存在 `pending/running` 任务时，`DELETE /api/music/songs/{id}` 返回 409；历史遗留的 running/pending 元数据在读时归一为 `failed` 后按可删除处理。

## REMOVED Requirements

### Requirement: 全局顶栏工程名/播放占位
**Reason**：全局层级展示工程与 transport 造成跨页面语义混乱，且按钮无行为。
**Migration**：工程名/草稿信息与真实 `TransportBar` 移入作曲工作区 `ComposeToolbar`；其他页面不再显示工程名。
