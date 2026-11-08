# SVC 多引擎 + 音色库 + 离线引擎包 + 完整桌面/服务分发（融合定稿）

> change-id: `add-seedvc-yingmusic-engines-and-desktop-distribution`
> 阶段：S0 已闭合 → S1 七方案对抗已闭合 → 融合定稿（本文）→ S2 契约冻结待 [V]

## 三段交接

### (1) 工程过程
- S0：核实现状（SVC 仅 `SoVITSSVCInferer` 子进程；入口 `/api/sovits-svc/*`；调用点 song_pipeline、duet_pipeline、tool_registry 的 svc 工具；配置仅 `sovits_svc`；分发仅 Dockerfile + bat；契约 9 文件，config/pyi 1.0.0）。
- S1：并行生成 7 条隔离方案（A 保守 / B 平衡 / C 引擎深集成 / D 分发体验 / E 插件化 / F 音色库 / G 离线可复现），完成共识与互斥分析。
- 人类裁决（2026-11-01 与 2026-11-07，AskUserQuestion）：见 §2 D1–D12。

### (2) 交接状态
- S0 需求分析：**已闭合**
- S1 多方案对抗与融合：**已闭合**（7 方案 + 融合定稿；GN-004 复审警示放行，agent 6ea6fd33-5954-4df1-b90c-fde649ae5a65）
- S2 契约冻结：**已闭合**（config 1.2.0 / pyi 1.1.0 + 3 份 1.0.0 新契约已落地；交付 [V] 2026-11-07 确认授权，ASK-20261107-03）
- S3 模块拆分：**已闭合**（T1–T13 + 台账）
- S4 并行开发：**已闭合**（T1–T11 实现完成；9.2b blockmap 差分已补实现）
- S5 契约校验：**已闭合**（后端全量 pytest 通过；契约 rubric 128 passed）
- S6 合流交付：**已闭合**（2026-11-08 交付 [V] 人类批准，ASK-20261108-01；blockmap 已补实现，安装包已用最终代码重建）

### (3) 最终结果
- 产出：spec.md（需求/架构/验收/融合记录）、tasks.md（13 任务与台账）、checklist.md（A–L 验收）、`.trae/documents/` 逐变更记录与 `test_reports/svc_dist_20261107/` 证据。
- 验证结论：后端/前端/CXFC/Docker/Windows 桌面/Linux 打包/enginepack synthetic/离线与迁移校验均通过；GN-004 两轮阻断后已用最终代码重建 Windows/Linux 安装包（打包态启动 + 安装/卸载/更新器复跑）；blockmap 块级差分已补实现（48/48 PASS）；未实跑项（Linux GUI、真实引擎联网安装与推理、Authenticode、systemd/NSSM、`--clean-data`、真实 enginepack）逐条登记，无伪 PASS；契约 [V] 已由交付 [V] 确认。

---

## 1. Why

1. 只有需训练模型的 so-vits-svc，无法零样本变声；Seed-VC / YingMusic-SVC 未接入。
2. SVC 硬编码在 `SoVITSSVCInferer` 与三处调用点，新增引擎会重复改造，且没有统一就绪/降级语义。
3. 零样本引擎以「参考音色」为输入，但当前系统没有音色资产层：无法试听、评分、跨引擎复用。
4. 交付形态只有源码 + bat + Docker：普通用户无法双击使用，也没有安装、升级、托盘、崩溃恢复；离线机器无法安装引擎。

## 2. 已裁决项（不可推翻）

| # | 决策点 | 裁决结果 |
|---|--------|---------|
| D1 | 引擎范围 | 同时接入 Seed-VC 与 YingMusic-SVC，作为 so-vits-svc 的可选替代（共 3 引擎） |
| D2 | 三种分发 | ① 服务态（浏览器前端）② Windows 桌面 ③ Linux 桌面 |
| D3 | 引擎代码与权重 | 不入 git；由脚本自动 clone（固定 commit）+ 下载权重（固定 revision）；离线通过 enginepack 介质交付（见 D11） |
| D4 | Linux 验证 | Linux 服务态必须 Docker 实测；Linux 桌面仅打包 + 静态校验，GUI 不实跑且必须显式标注 |
| D5 | 桌面壳 | Electron，仅限 `desktop/`；`frontend/` 不得依赖 Electron API（覆盖前序 spec 的「不引入 Electron」，范围仅桌面分发壳） |
| D6 | 默认引擎 | 仍为 `sovits_svc`；旧配置与旧调用零改动 |
| D7 | 引擎运行环境 | 每引擎独立 venv（`engines/<id>/.venv`），后端只做子进程调用与超时管理 |
| D8 | 引擎接入模式 | **薄封装子进程** + manifest 就绪检测（不采用常驻 sidecar / 完整插件 SDK） |
| D9 | 分发深度 | **完整桌面体验**：托盘常驻、开机自启、崩溃重启（熔断）、端口自愈、首启向导、日志查看器、自更新、卸载清理 |
| D10 | 音色库 | **纳入**：音色卡（参考音频 + 音域画像 + 质量分 + 标签 + 试听 + A/B），跨引擎复用 |
| D11 | 离线引擎包 | **纳入**：enginepack（lock/哈希/签名/文件级差分包/T0–T3 分层） |
| D12 | 融合方式 | 以 A/B/F 为引擎与音色基线，吸收 D 的桌面体验、G 的离线介质、E 的 manifest 版本字段、C 的诊断与预热思路（不采用常驻） |

> 裁决追踪：D1–D12 状态「已裁决」；D5 覆盖范围仅 `desktop/`；D8 与 D9/D10/D11 为 2026-11-07 追加裁决。

## 3. What Changes

### 3.1 引擎抽象层（薄封装）
- 新增 `workstation/services/svc/`：
  - `base.py`：`SvcEngine` 协议（`id`、`display_name`、`kind: trained|zero_shot`、`probe()`、`list_models()`、`infer()`）、`SvcRequest`/`SvcResult`、错误码。
  - `registry.py`：按 id 解析、就绪聚合（缓存 60s）、异常映射。
  - `manifest.py`：读写与校验 `engines/<id>/engine.json`（`schema_version`、`sdk_version`（manifest 契约版本，如 `"1.0"`）、`engine_id`、`kind`、`repo{url,commit}`、`runtime{venv,entry}`、`weights[{id,revision,sha256,path}]`、`cli.args_template`、`health{probe,timeout_s}`、`installed_at`）。
  - `sovits.py`：包装现有 `SoVITSSVCInferer`，行为/输出不变（回退 = 摘掉注册表挂载）。
  - `seedvc.py`、`yingmusic.py`：零样本适配器（子进程 + 参数模板）。
- 统一产物：`data/svc-results/<engine>_<uuid8>.wav`（16-bit PCM）；失败不留半成品。

### 3.2 Seed-VC 适配器
- 入口 `engines/seed-vc/inference.py`；零样本，需要参考音色。
- 参数映射（默认，`engine_params` 可覆盖）：`--source`、`--target`、`--output`、`--diffusion-steps 25`、`--f0-condition True`、`--semi-tone-shift <transpose>`、`--checkpoint <manifest>`、GPU 可用时 `--fp16`。
- 权重：HuggingFace `Plachtaa/seed-vc` 固定 revision；就绪需 venv 可执行 + checkpoint 存在 + `torch` 可导入。

### 3.3 YingMusic-SVC 适配器
- 入口与参数以 `engines/yingmusic-svc/engine.json` 的 `entry`/`args_template` 为准（安装脚本探测并写入，不硬编码未验证 CLI）。
- 零样本：参考音色 + `transpose` + `engine_params`；就绪需 repo/venv/权重齐全且 `--help` 预检通过。
- 权重：HuggingFace `GiantAILab/YingMusic-SVC` 固定 revision（基线原写 `ASLP-lab/YingMusic-SVC`，该仓库在 GitHub/HF 均 404，已按官方 README 更正）。

### 3.4 安装脚本（在线 + 离线）
`tools/install_svc_engine.py`（核心 + 插件钩子）+ `tools/svc_engines/{base,seedvc,yingmusic}.py`：
- 在线：`--engine seedvc|yingmusic --device auto|cpu|cuda --mirror hf|modelscope|none --cache-dir X`。
- 离线：`--offline --pack <path.enginepack> --no-weights`（详见 §3.8）。
- 流程：检查 git/python → clone（固定 commit）→ 独立 `.venv` → 安装 requirements（可选 `--torch-index`）→ 下载/校验权重 → 写 `engine.json`。
- 幂等、`--dry-run` 打印计划、`--json-events` 输出 `step/progress/error/exit_code`；失败退出码非 0，绝不写 `ready`。

### 3.5 音色库（参考音色资产层）
- 新增 `workstation/services/voice_refs/{store,analyze,quality,recommend,abtest}.py`：
  - 存储：`data/voice_refs/<vr_id>/{ref.wav,preview.wav,meta.json}` + `index.json`（列表摘要）。
  - 分析：复用 `vocal_analysis` 提取 F0 中位数/音域/P10/P90/voiced_ratio，加时长、削波率、静音比。
  - 质量分：0–100 + `issues[]`。
  - 推荐：音域区间距离 + 移调成本（首版不用说话人向量），默认仅作建议。
  - A/B：同一输入跨两个已就绪引擎推理，产物置 `data/voice_refs/ab/<job>/{A,B}.wav`，人工评分回写音色卡。
- API：`GET|POST /api/voice-refs`、`GET|DELETE /api/voice-refs/{id}`、`POST /api/voice-refs/{id}/ab`、`GET /api/voice-refs/{id}/export`（`.cxvoice` = zip{meta.json,ref.wav,preview.wav}）、`POST /api/voice-refs/import`（接受 `.cxvoice` 单卡包，或 `.cxvoicelib` = zip{cards/<vr_id>/{meta.json,ref.wav,preview.wav}} 多卡包）。
- 契约：`contracts/voice-ref.schema.json` 1.0.0；参考音频规范：16-bit PCM mono 44.1k WAV，8–60s，后端统一转码归一化。
- `POST /api/svc/infer` 与流水线增加 `voice_ref_id?`（与 `reference_audio_path` 二选一，`voice_ref_id` 优先）。

### 3.6 API、流水线与工具面
- 新增 `GET /api/svc/engines`（`{id,name,kind,ready,reasons[],models_count,install_hint,sdk_version}`）、`GET /api/svc/engines/{id}/models`、`POST /api/svc/infer`、`GET /api/svc/diagnostics`（最近推理耗时/退出码/引擎版本）。
- 旧 `POST /api/sovits-svc/infer`、`GET /api/sovits-svc/models` 保留为 `engine=sovits_svc` 兼容别名（响应形状不变）。
- `song_pipeline` 新增 `svc_engine`/`voice_ref_id`/`reference_audio_path`，任务 params 与步骤记录引擎；`duet_pipeline` 新增 `svc_engine` + **`voice_ref_id_a`/`voice_ref_id_b`** 与 **`reference_audio_path_a`/`reference_audio_path_b`**（分别指定两路音色；旧字段 `model_a`/`model_b` 保持不变；仅传单值 `voice_ref_id`/`reference_audio_path` 时两路共用）。
- `tool_registry` 的 `svc` 增加 `list_engines`，`infer` 透传新参数；`list_svc_engines`/`svc_infer` 以薄委托实现在 `tool_registry`；工具总数保持 18。

### 3.7 前端
- `svc.ts` 增加 engines/models/infer 新字段；新增 `voiceRefs.ts`。
- 翻唱页 / 合成对话框 / 合唱页：引擎选择器（就绪徽标、未就绪禁用 + 复制安装命令）、零样本引擎用「音色卡选择器」（也可临时上传）。
- 新增「音色库」Tab：列表、标签、试听、质量分、音域画像、A/B 试听与评分、导入导出。
- 模型页按引擎分区展示模型/权重/参考音色/就绪原因/诊断。
- 前端不引入 Electron API。

### 3.8 离线引擎包（enginepack）
- `tools/build_enginepack.py`（构建态，可联网）：固定 commit/revision → 下载 wheelhouse + 权重 → 产出 `<id>-<ver>-<plat>-<torch>.enginepack`（tar.zst）+ `INDEX.json` + `MANIFEST.sha256` + 签名（minisign，公钥内置）。
- 包内 `engine.lock.json`：repo_commit、hf_revision、逐文件 sha256、pip 精确版本。
- 安装态（断网）：`install_svc_engine.py --offline --pack ...` → 验签 → 包哈希 → 解包后逐文件比对 lock → 建 venv → `pip install --no-index --find-links=pack/wheelhouse` → 写 `engine.json`。
- 分层：T0 基础（现有 vendor + dist）、T1 +SeedVC、T2 +YingMusic、T3 +CUDA；默认只发 T0+T1。
- 差分包：文件级（新增/变更/删除清单），应用后必须校验「哈希=目标整包」。
- `.gitignore` 排除 `engines/seed-vc/`、`engines/yingmusic-svc/`、`engines/*/{checkpoints,.venv,engine.json}/`、`dist/enginepacks/`、`*.enginepack`；既有 `engines/demucs`、`engines/AudioSep` 保持原状。

### 3.9 三种分发
- **服务态**：`Dockerfile`（挂载 `/app/engines`、`/app/data`，引擎缺失降级说明）、`deploy/compose.yml`、`deploy/systemd/cx-voiceworkstation.service`、`deploy/windows/install-service.ps1`（NSSM 优先，缺失给手动指引）；浏览器 `/ui/`。
- **Windows 桌面**：
  - `desktop/` Electron：单实例、托盘常驻（关窗入托盘）、开机自启开关、端口 8200–8210 自愈（`/health` 握手带实例标记）、解释器链（内嵌裁剪运行时 → `.venv` → `vendor/python-3.13` → 系统 3.13）、崩溃退避重启（1/2/4/8s，60s 内 3 次熔断弹诊断）、日志轮转 + 内置查看器/导出、数据根 `%APPDATA%/CX-VoiceWorkStation`（portable 用程序目录）。
  - 首启向导（独立轻量页）：环境体检（解释器/磁盘/GPU/VC++/ffmpeg/端口）→ 选引擎 → 镜像与设备 → 安装（调 `--json-events` 流式进度，可取消/续传）→ 完成。
  - 打包：NSIS 单用户免管理员 + portable zip；内嵌裁剪 Python 运行时 + 离线 wheels。
  - 更新：electron-updater + 自建静态源，stable/beta 通道，清单 Ed25519 + SHA256，NSIS blockmap 差分；升级前 config 迁移 + 备份，失败回滚上一版本目录。
  - 卸载：默认保留数据，可勾选清理引擎/音色。
- **Linux 桌面**：同一 `desktop/` 代码，AppImage + deb，`.desktop` 与图标，解释器链含 `python3`（3.13 校验）；仅打包 + 静态校验（`--appimage-extract`、`dpkg -c`、`desktop-file-validate`、`ldd`），GUI 不实跑。

### 3.10 安全与边界
- 不做鉴权/账号；桌面与服务默认绑 `127.0.0.1`；Docker 内 `0.0.0.0` 由使用者控制暴露。
- 引擎输入/模型/音色路径必须在白名单内；`realpath` 必须落在根内（含符号链接攻击用例）。
- 更新清单必须验签；签名失败拒绝更新并提示。

## 4. Impact

- **Affected specs**：`port-vws-with-daw-frontend-and-mcp`（D5 覆盖 Electron 限制；工具面 `svc` 扩展；配置新增段）；`split-audio-workstation-cxfc-modelstation`（模型只读边界不变；新增本地引擎与音色库目录）。
- **Affected code**：
  - 新增：`workstation/services/svc/*`、`workstation/services/voice_refs/*`、`workstation/api/{svc,voice_refs}.py`、`tools/install_svc_engine.py`、`tools/svc_engines/{base,seedvc,yingmusic}.py`、`tools/build_enginepack.py`、`tools/verify_enginepack.py`、`desktop/*`、`deploy/*`、`contracts/{voice-ref.schema.json,svc-engine-manifest.schema.json,enginepack-lock.schema.json}`、`engines/{seed-vc,yingmusic-svc}/engine.json`（安装后生成）
  - 修改：`workstation/config.py`、`workstation/api/sovits_svc.py`、`workstation/services/{song_pipeline,duet_pipeline}.py`、`workstation/protocols/tool_registry.py`、`workstation/main.py`、`contracts/{workstation-config.schema.json,voicews_protocols.pyi}`（config 1.2.0 / pyi 1.1.0）、`tests/{test_protocol_contract,test_config_contract}.py`、`frontend/src/{api,components,pages,i18n}`、`README.md`、`AGENTS.md`、`tools/{install-offline.bat?}`→`install-offline.bat`、`tools/verify_offline.py`、`.gitignore`
  - 契约流程：按 rules-0 §十 / s0601 记录影响面；既有 6 份冻结契约不改。
- **BREAKING**：无对外破坏；旧 REST/流水线/工具调用保持。config 1.1.0→1.2.0（新增 `enginepack.require_signature`）与 pyi 1.1.0 均为 MINOR（只增）。

## 5. 技术约束与现状事实（2026-11-07 复核）

- 现状：`SoVITSSVCInferer` 子进程 + 300s 超时 + `models_dir` 白名单 + `data/svc-results`。
- 现状：`song_pipeline` 在 `svc_model` 为空时跳过 svc；`duet_pipeline` 两路共用配置；`svc` 工具 action 仅 `list_models`/`infer`。
- 已有可复用：`vocal_analysis`（音域/F0）、`voice_profile_store`（模型画像）、`tools/verify_offline.py`、`vendor/wheelhouse`、`vendor/python-3.13`、`frontend/dist` 入仓、`install-offline.bat`。
- 环境：Docker 29.7.2（Desktop 运行中）；WSL Ubuntu-24.04 无 DISPLAY；Node 24 / npm 11；`.venv` 3.13 + `vendor/python-3.13`；`C:\CX-O\CXO-ModelStation` 不存在（降级为空）。
- 单 worker；端口冲突由桌面壳自愈。

## 6. ADDED Requirements

### Requirement: R1 统一 SVC 引擎抽象
系统 SHALL 以 `services/svc` 协议 + 注册表统一所有 SVC 调用；除 `sovits.py` 内部外，任何模块 MUST NOT 直接实例化具体引擎。

#### Scenario: 引擎解析与归一
- **WHEN** 调用 `resolve_engine("seedvc")` 并成功推理
- **THEN** 产物为 `data/svc-results/seedvc_<uuid8>.wav`；未知 id 返回 `SVC_ENGINE_UNKNOWN`；失败不残留半成品

### Requirement: R2 Seed-VC 引擎
系统 SHALL 支持 Seed-VC 零样本歌唱变声，接受音色卡或参考音频，`transpose` 映射为半音移调。

#### Scenario: 零样本变声
- **WHEN** `{engine:"seedvc", audio_path, voice_ref_id, transpose:-2}`
- **THEN** 按 manifest 参数执行并产出 wav；缺参考音色返回 400；未就绪返回 503 + `reasons[]`

### Requirement: R3 YingMusic-SVC 引擎
系统 SHALL 通过 manifest 驱动接入 YingMusic-SVC，入口/参数取自 `engine.json`，不硬编码未验证 CLI。

#### Scenario: 模板与预检
- **WHEN** manifest 声明 `entry` 与 `args_template`
- **THEN** 按模板渲染执行；缺必需占位符判未就绪；`--help` 预检结果缓存 60s 且不加载权重

### Requirement: R4 引擎安装（在线/离线）
`install_svc_engine.py` SHALL 支持在线下载与离线 enginepack 安装，固定 commit/revision、独立 venv、幂等、`--dry-run`、`--json-events`，失败绝不写 ready。

#### Scenario: 幂等与失败
- **WHEN** 已安装后重跑，或 clone/下载失败
- **THEN** 重跑只补缺失项并 0 退出；失败退出码非 0 且打印修复命令

### Requirement: R5 就绪与降级
`GET /api/svc/engines` SHALL 返回三引擎就绪态；默认引擎 SHALL 为 `sovits_svc`；未就绪引擎不得影响其他引擎与作曲合成。

#### Scenario: 全引擎缺失
- **WHEN** 三引擎均未安装
- **THEN** 作曲合成（不变声）成功；翻唱推理 503 + 安装指引

### Requirement: R6 API 兼容与扩展
系统 SHALL 新增 `/api/svc/*` 并保留 `/api/sovits-svc/*` 兼容别名；旧字段与响应形状不变。

#### Scenario: 新旧接口
- **WHEN** 旧接口不带 engine / 新接口带 engine
- **THEN** 旧接口等价 `sovits_svc` 且形状一致；新接口额外返回 `engine`

### Requirement: R7 流水线与合唱
合成与合唱 SHALL 接受 `svc_engine`/`voice_ref_id`/`reference_audio_path`；合唱 SHALL 额外接受 `voice_ref_id_a`/`voice_ref_id_b` 与 `reference_audio_path_a`/`reference_audio_path_b`（分别指定两路音色，缺省回退单值字段）；任务记录与步骤展示引擎；旧 `model_a`/`model_b` 字段保持不变。

#### Scenario: 流水线变声
- **WHEN** 合成请求带 `svc_engine="seedvc"` 与 `voice_ref_id`
- **THEN** svc 步骤调用 Seed-VC，任务 params 记录引擎与音色卡

#### Scenario: 合唱双音色
- **WHEN** 合唱请求带 `voice_ref_id_a`/`voice_ref_id_b`
- **THEN** A/B 两路分别使用对应音色卡；仅传 `voice_ref_id` 时两路共用

### Requirement: R8 工具面
`svc` 工具 SHALL 新增 `list_engines`，`infer` 支持新参数；工具总数保持 18；MCP 与 CXFC 结果同构。

#### Scenario: 协议调用
- **WHEN** MCP `tools/call(svc,{action:"list_engines"})`
- **THEN** 返回三引擎就绪列表，与 CXFC `/call` 同构

### Requirement: R9 前端引擎选择
翻唱/合成/合唱 SHALL 提供引擎选择与就绪徽标；零样本引擎 SHALL 使用音色卡选择器；未就绪时禁用提交并展示安装命令。

#### Scenario: 未就绪与缺音色
- **WHEN** 引擎 `ready=false` 或零样本引擎未选音色卡
- **THEN** 提交禁用并给出可复制指引

### Requirement: R10 音色库
系统 SHALL 提供音色卡 CRUD、音域画像、质量分、标签、试听、A/B、导出导入与跨引擎复用；参考音频 MUST 归一化为 16-bit PCM mono 44.1k WAV（8–60s）。

#### Scenario: 建卡与分析
- **WHEN** 上传 12s 人声
- **THEN** 生成 `ref.wav`/`preview.wav`/`meta.json`，返回音域画像与质量分；列表 10ms 级返回摘要

#### Scenario: 导出导入
- **WHEN** 导出 `.cxvoice` 后再导入到另一实例
- **THEN** 音色卡 id/画像/评分/标签一致（id 冲突时生成新 id 并标注来源）

#### Scenario: A/B
- **WHEN** 对同一输入用两引擎 A/B
- **THEN** 产出 A/B 两文件并允许评分回写；未就绪引擎不可选

### Requirement: R11 桌面体验
Windows 桌面 SHALL 提供托盘常驻、开机自启开关、崩溃退避重启（熔断）、端口自愈、首启向导（体检/引擎安装流式进度）、日志查看器/导出、单实例。

#### Scenario: 崩溃与端口占用
- **WHEN** 后端子进程被杀，或 8200 被占用
- **THEN** 按退避重启（≤3 次/60s）并在熔断时弹诊断；端口自动尝试 8200–8210 并用实例标记握手

### Requirement: R12 服务态分发
系统 SHALL 提供服务态：Docker 镜像、compose、systemd unit、Windows 服务脚本；`/health` 健康检查。

#### Scenario: Docker 实测
- **WHEN** 构建并运行镜像
- **THEN** `/health` 200、`/ui/` 200、`/mcp` initialize 200、`/api/svc/engines` 返回三引擎（未装 ready=false）

### Requirement: R13 Windows 打包与更新
系统 SHALL 产出 NSIS（单用户免管理员）与 portable zip；内嵌裁剪运行时与离线 wheels；更新 SHALL 支持 stable/beta、签名校验、blockmap 差分、升级备份与失败回滚；卸载 SHALL 可选择保留数据。

> 实现现状（2026-11-08）：整包更新、签名校验、备份/回滚/config 迁移、卸载默认保留数据已实测；**blockmap 块级差分已实现**（只下载 descriptor+patch、旧块复用、重建后逐文件校验、patch 篡改拒绝，`npm run test:updater` 45/45 PASS）。

#### Scenario: 升级与卸载
- **WHEN** 从 v1 升级到 v2 后卸载
- **THEN** 升级保留数据/配置迁移成功；签名不符拒绝更新；卸载默认保留数据，勾选后清理引擎与音色

### Requirement: R14 Linux 桌面
系统 SHALL 产出 AppImage 与 deb，含 `.desktop` 与图标；解释器链含 `python3`（3.13 校验）；仅静态校验，GUI 不实跑。

#### Scenario: 静态校验
- **WHEN** 解包 AppImage 与 deb
- **THEN** 入口/图标/desktop 文件存在，`ldd` 无缺失；证据显式标注「GUI 未实跑」

### Requirement: R15 离线引擎包
系统 SHALL 提供 enginepack 构建、验签、离线安装、分层（T0–T3）与文件级差分包；安装后哈希 MUST 等于目标整包。

#### Scenario: 断网安装
- **WHEN** 断网执行 `install_svc_engine --offline --pack`
- **THEN** 验签与逐文件哈希通过后安装成功，`ready=true`；哈希不符或签名失败时非 0 退出且不写 ready

### Requirement: R16 配置与契约
`workstation-config.schema.json` SHALL 升至 1.2.0（1.1.0 新增 `svc`、`voice_library`、`desktop`、`updater`、`enginepack`；1.2.0 追加 `enginepack.require_signature`）；`voicews_protocols.pyi` SHALL 升至 1.1.0（新增引擎与音色库入口）；新增 `voice-ref.schema.json`、`svc-engine-manifest.schema.json`、`enginepack-lock.schema.json` 均 1.0.0；既有 6 份冻结契约不得修改。

#### Scenario: 契约校验
- **WHEN** 运行契约测试
- **THEN** config 校验通过；pyi 新签名匹配、旧签名不变；3 份新 schema 通过正反例

### Requirement: R17 验证矩阵
系统 SHALL 提供：适配器单测（mock 子进程）、API/流水线/工具面测试、音色库测试、安装与 enginepack 测试、前端 vitest + Playwright E2E + Mock 回归、Windows 桌面 Playwright-Electron 实测、Linux 服务态 Docker 实测、Linux 桌面打包静态校验。

#### Scenario: 不伪验证
- **WHEN** 某项无法实测（如 Linux 桌面 GUI、CPU 长推理）
- **THEN** 证据显式标注「未实跑」与原因，不记 PASS

### Requirement: R18 文档与离线口径
README/AGENTS SHALL 说明三引擎、音色库、enginepack、三种分发与更新/卸载；`verify_offline.py` SHALL 对已交付 enginepack 硬校验、未交付 WARN。

#### Scenario: 离线校验
- **WHEN** 未交付 enginepack 时执行
- **THEN** 输出 enginepack WARN、dist/vendor 仍硬校验

### Requirement: R19 资产不入 git
`.gitignore` MUST 排除引擎目录、权重、venv、engine.json、`dist/enginepacks/`、`*.enginepack`；既有 `engines/demucs`、`engines/AudioSep` 保持原状。

#### Scenario: 安装后工作区干净
- **WHEN** 完成在线或离线安装
- **THEN** `git status --porcelain` 不出现引擎/包产物

### Requirement: R20 路径与更新安全
所有引擎/音色/模型路径 MUST 经白名单与 `realpath` 校验；更新清单 MUST 验签，签名失败拒绝更新。

#### Scenario: 越界与伪造
- **WHEN** 请求越界路径或伪造更新清单
- **THEN** 分别返回 400 与拒绝更新，并记录可读原因

## 7. MODIFIED Requirements

### Requirement: 配置加载
新增 `svc`、`voice_library`、`desktop`、`updater`、`enginepack` 段；`sovits_svc` 段保留为兼容来源（`svc.engines.sovits_svc` 优先）；新增 `CXO_VWS_SVC_DEFAULT_ENGINE`、`CXO_VWS_ENGINE_ROOT`、`CXO_VWS_DATA_ROOT`。

### Requirement: 工具面 `svc`
action 由 2 个扩为 3 个（`list_models`/`list_engines`/`infer`），参数向后兼容，工具名与总数不变。

### Requirement: 前端 SVC 客户端
`svcApi` 增加引擎相关方法；新增 `voiceRefsApi`；旧页面无引擎时行为不变。

### Requirement: 离线校验
新增 enginepack 段（已交付硬校验、未交付 WARN），不改变 dist/vendor 的 FAIL 级口径。

## 8. REMOVED Requirements

无（不做常驻 sidecar、不做完整插件 SDK、不做账号鉴权、不做 macOS）。

## 9. 架构设计

### 9.1 目录与边界

```text
workstation/services/svc/
  base.py registry.py manifest.py sovits.py seedvc.py yingmusic.py
workstation/services/voice_refs/
  store.py analyze.py quality.py recommend.py abtest.py
workstation/api/{svc,voice_refs}.py
tools/install_svc_engine.py
tools/svc_engines/{base,seedvc,yingmusic}.py
tools/{build_enginepack,verify_enginepack}.py
engines/{seed-vc,yingmusic-svc}/   # 安装后生成（不入 git）
data/voice_refs/                   # 音色卡（运行数据）
desktop/                           # Electron 壳（main/preload/setup/builder/icons）
deploy/  compose.yml  systemd/  windows/
dist/enginepacks/                  # 离线介质（不入 git）
```

- `svc` 包不导入 `api`；`api/svc.py` 只经 `registry`；`voice_refs` 只经 `store`。
- `desktop/` 不写业务逻辑、不导入 `workstation`；只做进程管理/窗口/托盘/更新/向导。
- `frontend/` 不依赖 Electron API。

### 9.2 引擎契约（冻结值）

| 项 | 冻结值 |
|----|--------|
| 引擎 id | `sovits_svc` / `seedvc` / `yingmusic` |
| 默认引擎 | `sovits_svc` |
| 统一请求 | `engine?`、`audio_path`、`model_path?`、`speaker_id?`、`transpose?`、`reference_audio_path?`、`voice_ref_id?`、`engine_params?` |
| 统一响应 | `{status, output_filename, audio_url, engine}` |
| 错误码 | `SVC_ENGINE_UNKNOWN`(400)、`SVC_ENGINE_NOT_READY`(503)、`SVC_INFER_FAILED`(502)、`SVC_INFER_TIMEOUT`(504)、`VOICE_REF_INVALID`(400) |
| 就绪 DTO | `{id,name,kind,ready,reasons[],models_count,install_hint,sdk_version}` |
| 超时 | sovits 300s；零样本默认 900s；`engine_params.timeout_seconds` 上限 1800s |
| 输入白名单 | `data/input`、`data/voice_refs`、`data/music/songs`；模型限引擎目录与 `models_dir` |
| 契约版本 | config 1.2.0、pyi 1.1.0；新增 voice-ref 1.0.0、svc-engine-manifest 1.0.0、enginepack-lock 1.0.0 |

### 9.3 桌面壳进程模型（完整体验）

```text
Electron main
  ├ 单实例锁 / 托盘（关窗入托盘）/ 开机自启开关
  ├ 解释器链：resources/python → .venv → vendor/python-3.13 → python3.13/python3
  ├ 端口：8200–8210 探测 + /health 实例标记握手
  ├ spawn uvicorn（CXO_VWS_DATA_ROOT/CXO_VWS_ENGINE_ROOT/PYTHONPATH）
  ├ 状态机 STARTING→READY→DEGRADED→DEAD；崩溃退避 1/2/4/8s，60s 内 3 次熔断
  ├ 日志轮转 + 内置查看器 + 导出诊断包（版本/脱敏配置/体检/末 2000 行）
  └ 退出：SIGTERM → 3s → kill（Win taskkill /T /F）；Job Object 防孤儿
```

### 9.4 分发与离线矩阵

| 分发 | 产物 | 前端 | 后端 | 更新 | 验证 |
|------|------|------|------|------|------|
| 服务态 | Docker/compose/systemd/服务脚本 | 浏览器 `/ui/` | 容器/系统 Python | 重建镜像 | Docker 实测 |
| Windows 桌面 | NSIS + portable | Electron | 内嵌运行时子进程 | 自更新（签名/通道/差分/回滚） | Electron 实测 |
| Linux 桌面 | AppImage + deb | Electron | python3.13 子进程 | 手动替换/包管理器 | 打包 + 静态校验（GUI 未实跑） |
| 离线引擎 | enginepack T0–T3 + 差分包 | — | 断网安装 | 整包/差分 | 哈希 + 断网安装实测 |

## 10. 并行编排与 Subagent 台账

> 并发凭据：用户在 `port-vws-with-daw-frontend-and-mcp` §2#9 明示解除并行上限；本 spec 默认最多 3 个并发分支。

| 阶段标签 | [P]组 | subagent_type | 预期产物 | actual agent id | 第二落点 | 失败回退点 | 状态 |
|---------|------|--------------|---------|-----------------|---------|-----------|------|
| S1-A 保守 | P1 | parallel-sub-agent | 方案 A | a3ce58a9-0467-4b5d-8812-cbe4950be116 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-B 平衡 | P1 | parallel-sub-agent | 方案 B | 48181585-ed0c-461c-bf33-cd83af67d46d | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-C 引擎深集成 | P2 | parallel-sub-agent | 方案 C | 9c9987d7-306c-4855-ac4f-eb278d36ef66 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-D 分发体验 | P2 | parallel-sub-agent | 方案 D | e4bcc090-bdf7-4018-af3a-c91b4bf9450c | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-E 插件化 | P2 | parallel-sub-agent | 方案 E | 901ab9ba-e2c4-4d1c-9ed8-c3f8baf2e571 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-F 音色库 | P3 | parallel-sub-agent | 方案 F | 9eb4604b-a7c2-4ddc-806f-2ed51d055316 | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| S1-G 离线包 | P3 | parallel-sub-agent | 方案 G | d7144892-7aa4-438e-8f6f-a695a595467f | `.trae/documents/20261107_模块0_SVC七方案对抗.md` | S0 闭合点 | 已完成 |
| T1 引擎抽象/契约 | — | parallel-sub-agent | svc 包 + config + 契约 | 待回填（启动后填入真实拉起ID） | `.trae/documents/<date>_模块2_SVC引擎抽象.md` | 执行时实测基线 | 待启动 |
| T2 Seed-VC | P-A | parallel-sub-agent | 适配器 + 安装插件 | 待回填 | `.trae/documents/<date>_模块2_SeedVC.md` | T1 | 待启动 |
| T3 YingMusic | P-A | parallel-sub-agent | 适配器 + 安装插件 | 待回填 | `.trae/documents/<date>_模块2_YingMusic.md` | T1 | 待启动 |
| T4 音色库后端 | P-A | parallel-sub-agent | store/analyze/quality + API | 待回填 | `.trae/documents/<date>_模块3_音色库后端.md` | T1 | 待启动 |
| T5 API/pipeline/工具面 | — | parallel-sub-agent | /api/svc + 兼容 + 流水线 + 工具 | 待回填 | `.trae/documents/<date>_模块2_SVC接入.md` | T1–T4 | 待启动 |
| T6 前端（引擎/音色库） | P-B | parallel-sub-agent | 选择器 + 音色库 Tab + 单测/E2E | 待回填 | `.trae/documents/<date>_模块3_SVC前端.md` | T5 | 待启动 |
| T7 服务态分发 | P-C | parallel-sub-agent | Docker/compose/systemd/服务脚本 + 实测 | 待回填 | `.trae/documents/<date>_模块5_服务态分发.md` | T5 | 待启动 |
| T8 Windows 桌面壳 | P-C | parallel-sub-agent | Electron（托盘/自启/重启/日志/向导） | 待回填 | `.trae/documents/<date>_模块5_Windows桌面.md` | T5 | 待启动 |
| T9 Windows 打包与更新 | P-D | parallel-sub-agent | NSIS/portable + 更新器 + 卸载 | 待回填 | `.trae/documents/<date>_模块5_Windows打包.md` | T8 | 待启动 |
| T10 Linux 桌面打包 | P-D | parallel-sub-agent | AppImage/deb + 静态校验 | 待回填 | `.trae/documents/<date>_模块5_Linux桌面.md` | T8 | 待启动 |
| T11 enginepack | P-E | parallel-sub-agent | build/verify/offline install + 差分 | 待回填 | `.trae/documents/<date>_模块5_离线引擎包.md` | T1/T2/T3 | 待启动 |
| T12 回归与证据 | — | parallel-sub-agent | pytest/前端/E2E/Docker/Electron/enginepack | 待回填 | `.trae/documents/test_reports/svc_dist_<date>/summary.json` | T5–T11 | 待启动 |
| T13 文档与 AGENTS | — | parallel-sub-agent | README/AGENTS/离线口径 | 待回填 | `.trae/documents/<date>_模块5_文档.md` | T12 | 待启动 |
| GN-004 融合审查 | — | GN-004 | 融合定稿审查结论 | 待回填 | `.trae/documents/<date>_模块0_融合审查.md` + `current-note.md` | S1 融合点 | 待启动 |
| GN-004 交付前审查 | — | GN-004 | 交付审查结论 | 待回填 | `.trae/documents/test_reports/svc_dist_<date>/summary.json` + `current-note.md` | T13 | 待启动 |

## 11. 风险与回退

| 风险 | 影响 | 缓解 |
|------|------|------|
| 引擎 CLI 与本 spec 不符 | 适配器不可用 | manifest 驱动 + `--help` 预检；不臆造参数 |
| 权重体积大/许可限制 | 无法分发 | 不入 git；enginepack 由使用方在联网机生成，README 明示许可归属 |
| 三引擎 venv 占盘（CPU 全量约 4–6GB；含 CUDA 变体与离线介质约 6–12GB） | 首次安装慢 | 分层 T0–T3、默认只发 T0+T1、`--cache-dir` 续传 |
| 无 GPU 推理超时 | 翻唱失败 | 零样本默认 900s、上限 1800s、CPU 提示 |
| Electron 进程树/端口泄漏 | 残留进程 | Job Object + taskkill /T + 握手 + 退出断言 |
| 未签名安装包被拦截 | 安装受阻 | 明示风险 + 哈希 + 可选签名 |
| GNOME 无托盘 | 体验降级 | AppIndicator 或降级为窗口常驻 |
| Linux 桌面无法 GUI 实测 | 交付风险 | 打包 + 静态校验 + 显式「未实跑」 |
| 音色库与 trained 画像漂移 | 标签混乱 | `voice_profile_store` 只读训练集，音色卡只读单文件，不做双向同步 |
| 契约 1.1.0→1.2.0 升级 | 下游漂移 | 只增不改；旧签名保留；新增 3 schema 独立版本 |

## 12. 验收口径

1. 后端 pytest 全绿（基线以执行时实测为准）；契约 rubric（config 1.2.0 / pyi 1.1.0 / 3 新 schema）通过。
2. `/api/svc/engines` 返回三引擎；未安装 `ready=false` + `install_hint`；旧 `/api/sovits-svc/*` 兼容用例通过。
3. 音色库：建卡→分析→质量分→试听→A/B→导出导入往返通过；越界路径（含符号链接）返回 400。
4. 安装脚本 `--dry-run`/`--json-events` 用例通过；在线安装（网络允许）或 enginepack 离线安装至少一种实测产出 `ready=true`。
5. enginepack：构建→验签→哈希→断网安装→`ready=true`；篡改任一文件必须 FAIL；差分包应用后哈希等于整包。
6. 前端 tsc 0 错、vitest 全绿、build 成功；引擎选择/音色卡/未就绪禁用有单测 + Playwright E2E + `VITE_MOCK=1` 回归（s0402 证据落盘）。
7. Windows 桌面：Playwright-Electron 实测（窗口、`/health`、托盘/关窗、崩溃重启、端口自愈、退出无残留）；NSIS 与 portable 产物存在。
8. Linux 服务态：Docker 构建 + 运行实测（`/health`、`/ui/`、`/mcp`、`/api/svc/engines`、音色库 API）。
9. Linux 桌面：AppImage 与 deb 产物存在、解包含入口/图标/desktop、`ldd` 无缺失；证据标注「GUI 未实跑」。
10. `git status` 无引擎/enginepack 产物；既有 `engines/demucs`、`engines/AudioSep` 保持原状。
11. README/AGENTS 覆盖三引擎、音色库、enginepack、三分发、更新与卸载、安全边界。
12. 未实跑项显式登记；无伪 PASS；GN-004 交付前审查通过或警示放行且人类知悉。

## 13. S1 七方案记录与融合结论

| 方案 | 倾向 | 被采纳 | 被舍弃 |
|------|------|--------|--------|
| A 保守 | 最小改动/最快回退 | 薄封装、manifest、portable P0、回退=摘挂载 | 不做安装器/自更新/托盘 |
| B 平衡 | 体验与交付平衡 | 复用已有后端、崩溃重启上限、voice_refs 元数据、分批 | 不做自更新 |
| C 引擎深集成 | 常驻 sidecar + embedding 音色库 | 诊断接口、预热思路（仅记录，不实现常驻） | 常驻 sidecar、embedding |
| D 分发体验 | 托盘/自启/更新/向导 | **全量采纳**（完整桌面体验） | 不做 MSIX/macOS |
| E 插件化 | 插件 SDK/能力协商 | manifest `schema_version`/`sdk_version` 字段、fake fixture 测试思路 | 完整 SDK/能力协商矩阵 |
| F 音色库 | 音色卡/质量分/A/B | **全量采纳** | 不做 embedding 推荐/自动删除 |
| G 离线包 | enginepack/签名/差分/分层 | **全量采纳** | 不做公开镜像站/二进制 delta |

**融合主线**：A/B 的薄封装骨架 + F 的音色资产层 + D 的完整桌面体验 + G 的离线介质 + E 的 manifest 版本字段 + C 的诊断接口。

**未闭合项**：无阻断；残余风险见 §11。


