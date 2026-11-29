# CX-VoiceWorkStation

独立运行的作曲 / 翻唱工作站：FastAPI 后端 + 全新自研专业 DAW 前端 + MCP / CXFC 双协议。

> 本服务从 CX-O 单体仓迁出，契约、数据与引擎均自包含在项目内；外部模型 / 声库为只读依赖。

## 能力

- 作曲：五线谱总谱编辑器、22 命令草稿总线（含轨道重命名与草稿 BPM 写回）、GM 128 伴奏轨、自动编曲、撤销/重做、校验与合成；作曲工作区采用单一走带实例与统一选择模型（工具栏常驻、谱面编辑/播放光标/轨道编排/紧凑布局联动）；合成完成后走带自动切成品音频。
- 音频工程：多轨时间线、导入/录制、切割/修剪、淡入淡出、增益、静音/独奏、本地监听、服务端混音导出。
- 翻唱：受控上传、音域分析、推荐转调、SVC 推理；双人合唱：分离 → 分析 → 双声部推理 → 混音。
- SVC 三引擎：`sovits_svc`（默认，需训练权重）/ `seedvc` / `yingmusic`（后两者零样本，只需参考音色），统一就绪与降级语义。
- 音色库：音色卡（参考音频 + 音域画像 + 质量分 + 标签 + 试听 + A/B），跨引擎复用，导出 `.cxvoice` / 导入 `.cxvoicelib`。
- 媒体：歌曲库、音频库（songs / svc-results / duet / projects）、波形峰值、导出 WAV/MIDI/MusicXML（MP3 视 ffmpeg 而定）。
- 歌曲库容错：服务重启后遗留的 `running/pending` 历史任务在读时归一为 `failed`（「服务重启，任务已中断」），历史歌可直接删除；仅进程内真实运行任务返回 409。
- 协议：CXFC 插件（`/tools` `/skills` `/call` + 注册心跳）；MCP（stdio + Streamable HTTP `/mcp`），18 工具 / 3 prompts / 3 resources。
- 体验：dockview 可拖拽工作区、深浅主题、zh-CN/en-US、快捷键与命令面板、基础无障碍。
- 分发：服务态（Docker / compose / systemd / Windows 服务）、Windows 桌面（Electron 托盘 / 自启 / 崩溃重启 / 自更新）、Linux 桌面（AppImage / deb）；桌面启动在端口可导航（`GET /ui/` 200）时即进入主界面，开发态实测冷启动中位数约 2.7–2.9s。

## 安装

### 在线安装

```bat
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
cd frontend && npm ci && npm run build && cd ..
```

### 离线安装

```bat
install-offline.bat
```

离线包包含 `vendor/wheelhouse`（cp313）、`vendor/npm-cache` 与 `vendor/python-3.13`（可移植 CPython 3.13.9 运行时，已预装后端依赖）。`install-offline.bat` 会优先使用该运行时；缺失时才探测 `py -3.13`、`C:\CX-O\py311` 或全局 python。

**Python 版本口径**（源码安装与离线安装不同，勿混用）：

| 场景 | 要求 | 依据 |
|------|------|------|
| 源码安装（联网 `pip install -r requirements.txt`） | **≥ 3.10** | `pyproject.toml` 的 `requires-python = ">=3.10"` |
| 离线安装（`install-offline.bat` + `vendor/wheelhouse`） | **固定 3.13** | wheelhouse 全部为 cp313 wheel，无其他解释器版本可用 |

因此 `install-offline.bat` 的断言是「主版本 3 且次版本 ≥ 13」：低于 3.13 直接报错退出（可读中文提示 + 当前 `--version` 输出）；高于 3.13（如 3.14）会通过断言但打印「wheelhouse 仅含 cp313」警告——离线安装请始终使用 `vendor/python-3.13`。

## 启动

| 场景 | 命令 |
|------|------|
| 生产（后端 + 已构建前端） | `start.bat` → http://127.0.0.1:8200/ui/ |
| 开发（后端 + Vite dev） | `start-dev.bat` → http://127.0.0.1:5173 |
| MCP stdio | `start-mcp.bat`（需先启动后端） |

要求：单 worker（`--workers 1`）。内存草稿注册表与流水线单例不跨进程。

## SVC 引擎能力矩阵

| 引擎 id | 类型 | 需要什么 | GPU / CPU 预期 | 默认超时 |
|---------|------|---------|----------------|---------|
| `sovits_svc`（默认） | 训练型（trained） | 已训练模型文件；模型列表来自 `sovits_svc.models_dir`（默认只读指向 `C:\CX-O\CXO-ModelStation\data\models\sovits_svc`，缺失时列表为空） | 取决于模型与显卡；仓库不含权重 | 300s |
| `seedvc` | 零样本（zero_shot） | 无需训练：一张参考音色（音色卡或参考音频）+ 安装脚本下载的固定 revision 权重 + 独立 venv | `--device cuda` 可用 fp16；纯 CPU 明显更慢，默认 900s，可上调至 1800s | 900s |
| `yingmusic` | 零样本（zero_shot） | 同上；入口固定为 `my_inference.py`，参数模板以 `engines/yingmusic-svc/engine.json` 的 `entry` / `args_template` 为准 | 同上 | 900s |

- 引擎 id 与默认值冻结在 `contracts/workstation-config.schema.json`（1.2.0）与 `contracts/svc-engine-manifest.schema.json`（1.0.0）；就绪唯一真相源是 `engines/<id>/engine.json`。
- 默认引擎仍为 `sovits_svc`（`svc.default_engine`）：旧配置、旧 `/api/sovits-svc/*` 调用零改动，响应形状不变。
- 降级：任一引擎未安装/未就绪时 `GET /api/svc/engines` 返回 `{id,name,kind,ready,reasons[],models_count,install_hint,sdk_version}`；推理返回 503（`SVC_ENGINE_NOT_READY`），零样本缺参考音色 400（`VOICE_REF_INVALID`），未知引擎 400（`SVC_ENGINE_UNKNOWN`），推理失败 502、超时 504。未就绪引擎不影响其他引擎，也不影响不做变声的作曲合成。
- 超时：`sovits_svc` 300s；零样本默认 900s，`engine_params.timeout_seconds` 上限 1800s。CPU 环境建议先用短片段试跑。
- 变调：`seedvc` 支持 `transpose`（`--semi-tone-shift`）；`yingmusic` 的真实 CLI 无变调参数，传入的 `transpose` 会被忽略并写 warning 日志（需要变调请先用 `seedvc` 或外部预处理）。
- 统一产物：`data/svc-results/<engine>_<uuid8>.wav`（16-bit PCM）；失败不留半成品。

## 引擎安装

- 模型页（`/ui/` → 模型）对零样本引擎提供「下载/安装」按钮，复用同一 `tools/install_svc_engine.py --json-events` 流程，展示 clone/venv/pip/weights/manifest 步骤进度与失败原因，成功后自动刷新就绪状态；重复点击在运行中复用同一任务。`sovits_svc` 为内置引擎不显示按钮，`install_hint` 保留为手动兜底。

### 在线安装（需联网 + git）

```bat
.venv\Scripts\python tools\install_svc_engine.py --engine seedvc --device auto
.venv\Scripts\python tools\install_svc_engine.py --engine yingmusic --device auto --mirror modelscope
```

- 全部参数：`--engine seedvc|yingmusic`、`--device auto|cpu|cuda`、`--mirror hf|modelscope|none`、`--cache-dir`、`--torch-index`、`--no-deps`、`--no-weights`、`--dry-run`、`--json-events`。
- 流程（已实现，核心脚本统一输出 `step` 事件）：`git init` + `git remote add` + `git fetch --depth 1 origin <commit>` + `git checkout FETCH_HEAD` → 建独立 venv（`engines/<id>/.venv`）→ `pip install -r requirements.txt`（`--torch-index` 作为 extra-index）→ 下载并校验权重 → 写 `engines/<id>/engine.json` → 原子 rename。任一步失败清理 staging、退出码非 0、绝不写 manifest。
- 固定 pin（40 位 commit，禁止占位/分支兜底；`--dry-run` 会打印实际值）：
  - Seed-VC：repo `Plachtaa/seed-vc` @ `51383efd921027683c89e5348211d93ff12ac2a8`；权重 `huggingface.co/Plachta/Seed-VC` @ `257283f9f41585055e8f858fba4fd044e5caed6e`，`DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema.pth`（sha256 固定）。
  - YingMusic-SVC：官方仓为 `GiantAILab/YingMusic-SVC` @ `4974a80c6044c4557059548409379f6365129f88`（原 `ASLP-lab/...` 已 404，按官方 README 更正）；权重 `GiantAILab/YingMusic-SVC` @ `da6b73938afeb7ede4c8d93ef007af2abb04ef49`，`YingMusic-SVC-full.pt`（sha256 固定）；入口 `my_inference.py`。
- 镜像：`--mirror hf`（默认）与 `none` 均走官方 HF（或 `HF_ENDPOINT` 指定的镜像域名）；`--mirror modelscope` 走 `https://modelscope.cn/models/<repo>/resolve/<revision>/<file>`。`--no-deps` / `--no-weights` 只用于缩短链路验证，`--no-weights` 安装后**不视为 ready**。
- **边界（如实）**：在线代码路径完整（clone/venv/pip/weights/manifest + 失败清理）。本机实测在 `git fetch` 阶段因网络 `Connection was reset` 失败（退出码 1、无 manifest、无 staging 残留）；即「真实引擎 `ready=true`」仍未实跑。完整实测记录见 `.trae/documents/20261107_模块2_在线安装.md`。

### 离线安装（断网）

```bat
.venv\Scripts\python tools\install_svc_engine.py --offline --pack dist\enginepacks\seedvc-1.0.0-win-x64-cpu.enginepack --index dist\enginepacks\INDEX.json
```

- 可选 `--pubkey <minisign 公钥>`（包已签名时必需）、`--diff`（应用差分包，需先装基包）、`--allow-unsigned`（显式放行未签名包）。
- 签名默认 **fail-closed**（配置 `enginepack.require_signature=true`）：未签名包直接拒绝；只有确认来源可信时显式 `--allow-unsigned` 才放行并输出 WARN。
- 顺序：验签 → 包哈希与 INDEX 登记比对 → 解包 → 逐文件 sha256 → 建 venv → `pip install --no-index --find-links=<pack>/wheelhouse` → 写 `engine.json` → 复核就绪。任一步失败都不写 manifest（不产生假 ready），退出码非 0。

### 构建 enginepack

```bat
.venv\Scripts\python tools\build_enginepack.py --engine seedvc --version 1.0.0 ^
  --platform win-x64 --torch cpu --tier T1 ^
  --wheelhouse vendor\wheelhouse --weights <本地权重目录> ^
  --commit <固定 commit> --hf-revision <固定 revision>
.venv\Scripts\python tools\verify_enginepack.py --pack dist\enginepacks\seedvc-1.0.0-win-x64-cpu.enginepack
```

- 产出到 `dist/enginepacks/`：`<id>-<ver>-<plat>-<torch>.enginepack`（tar.zst，缺 zstd 时回退 tar.gz）+ `INDEX.json` + `MANIFEST.sha256` + 可选 `.minisig`；包内 `engine.lock.json` 受 `contracts/enginepack-lock.schema.json`（1.0.0）约束。
- 分层：T0 基础（现有 vendor 与前端 dist，不出包）、T1 +SeedVC、T2 +YingMusic、T3 +CUDA（`cu12x` 别名映射 `cu124`）；默认只发 T0+T1。
- 差分：`--diff-from <基包>` 生成文件级差分包，应用后必须校验「逐文件哈希 = 目标整包」。
- `--lock-only --synthetic` 只用于链路验证，包内标记 `synthetic: true`，不是可推理的真实包。
- 介质不入 git：`dist/enginepacks/`、`*.enginepack`、`engines/seed-vc/`、`engines/yingmusic-svc/`、`engines/*/{checkpoints,.venv,engine.json}` 均已排除（`engines/demucs`、`engines/AudioSep` 保持原状）。
- **权重许可归属**：引擎代码、权重与 enginepack 均不随本仓库分发，由使用方在联网机器生成并自行保管；许可归属上游项目（Seed-VC `Plachtaa/seed-vc`、YingMusic-SVC `GiantAILab/YingMusic-SVC`），使用或再分发前请自行确认其条款。

## 音色库（参考音色资产层）

- 入口：`/ui/` → 「音色库」Tab（`#/voices`，共 8 个 Tab 中的第 4 个）。
- 参考音频规范：16-bit PCM mono 44.1kHz WAV，时长 8–60s；后端统一转码归一化，越界或无法解码返回 400（`VOICE_REF_INVALID`）。
- 能力：音域画像（F0 中位数 / P10 / P90 / voiced_ratio / 跨段稳定性）、0–100 质量分 + 可读 `issues[]`、4s 试听片段、标签、按音域距离与移调成本给建议、同一输入跨两个已就绪引擎 A/B 试听并评分回写。
- 导出/导入：单卡 `.cxvoice`（zip：`meta.json` / `ref.wav` / `preview.wav`）；导入接受 `.cxvoice` 或 `.cxvoicelib`（多卡包 `cards/<vr_id>/…`）；id 冲突时生成新 id 并标注来源。
- 存储：`data/voice_refs/<vr_id>/{ref.wav,preview.wav,meta.json}` + `index.json`；A/B 产物 `data/voice_refs/ab/<job>/{A,B}.wav`（`job.json` 记录）。根目录可用 `voice_library.data_dir` 覆盖。
- API：`GET|POST /api/voice-refs`、`GET|DELETE /api/voice-refs/{id}`、`GET /api/voice-refs/{id}/preview`、`GET /api/voice-refs/{id}/export`、`POST /api/voice-refs/import`、`POST /api/voice-refs/{id}/ab`。
- 与推理联动：`POST /api/svc/infer`、合成（`svc_engine` / `voice_ref_id` / `reference_audio_path`）与合唱（`voice_ref_id_a`/`_b`、`reference_audio_path_a`/`_b`，缺省回退单值）都接受音色卡；同一请求中 `voice_ref_id` 优先于 `reference_audio_path`。

## 分发

### 服务态（浏览器 + 容器 / 系统服务）

- `deploy/compose.yml`：端口默认绑定回环 `127.0.0.1:8200:8200`（不暴露到所有网卡；LAN 场景需自行改绑并先自备鉴权与防火墙）；卷 `../data:/app/data`、`../engines:/app/engines:ro`；可选挂载 `../config.json:/app/config.json:ro`；`restart: unless-stopped` + `/health` 健康检查。

  ```bat
  docker compose -f deploy/compose.yml up -d --build
  ```

- 引擎必须挂载到容器 `/app/engines`：镜像不含引擎与权重，未挂载时三引擎 `ready=false`，服务仍可启动（作曲与不变声路径不受影响）。
- systemd：`deploy/systemd/cx-voiceworkstation.service`（默认 `WorkingDirectory=/opt/cx-voiceworkstation`，按实际部署路径调整；注入 `PYTHONPATH` / `CXO_VWS_DATA_ROOT` / `CXO_VWS_ENGINE_ROOT`；`Restart=on-failure`、`RestartSec=5`）。
- Windows 服务：`deploy/windows/install-service.ps1`，子命令 `install|start|stop|status|uninstall`；优先 NSSM，缺失时打印 `sc.exe create` 手动指引（退出码 2）。
- 实测口径：Docker 构建 + 运行已实测（`/health`、`/ui/`、`/mcp` initialize 与 `tools/list`、`/api/svc/engines` 三引擎 `ready=false`、`/api/voice-refs` 全部 200）；systemd 真实加载与 NSSM 真实安装**未实跑**（本机 Windows / 无 systemd / 无 NSSM），仅静态校验脚本与 unit 字段。

### Windows 桌面（Electron）

```bat
cd desktop
npm install
npm start             :: 开发模式
npm run test:e2e      :: Playwright-Electron 实测
npm run test:updater  :: 更新器端到端（本地静态源 + 验签 + 回滚）
npm run dist          :: NSIS + portable
```

- 产物（`desktop/dist/`，已 gitignore）：`CX-VoiceWorkStation-Setup-<ver>-x64.exe`（NSIS，`perMachine=false` 单用户免管理员、可改安装目录）、`CX-VoiceWorkStation-<ver>-portable-x64.exe`、`win-unpacked/`。
- 数据根：安装版 `%APPDATA%\CX-VoiceWorkStation`；portable `<程序目录>\data`；开发态 `<项目根>\data`；`CXO_VWS_DATA_ROOT` 优先级最高。打包态首次启动会把歌曲 / 上传 / 分离 / 工程 / 音色库 / 引擎路径写入 `resources/config.json`（用户已有值优先）。
- 体验：启动直达主界面——端口一可导航（TCP connect + `GET /ui/` 200）即导航 `/ui/`，不等完整 READY，后端 >3s 才显示启动状态页；开发态冷启动 3 次中位数 2918ms（≤3s）。单实例；关窗入托盘；开机自启开关；端口 8200–8210 自愈（`/health` 实例标记握手，避免重复 spawn）；崩溃退避重启 1/2/4/8s，60s 内 3 次熔断并展示诊断页；首启向导（环境体检 → 选引擎 → 镜像与设备 → 流式安装，可取消）；日志查看器与诊断包导出。
- 日志：`%APPDATA%\CX-VoiceWorkStation\logs\app.log`（单文件 10MB × 5 份，`CXO_VWS_DESKTOP_HOME` 可覆盖）。诊断包为单个 JSON：版本、路径、状态机快照、环境体检、脱敏配置（`password/secret/token/api_key/credential/auth` → `***`）、末 2000 行日志。
- 更新：`updater.channel = stable|beta`；清单 Ed25519 验签 + SHA256 + 逐文件校验；支持 **blockmap 块级差分**（`diff.algorithm=blockmap`：客户端只下载 descriptor + patch，复用旧安装目录中相同块重建目标文件，重建后逐文件校验；patch 篡改/哈希不符一律拒绝），未提供差分时回退整包；升级前备份与 config 迁移，失败回滚上一版本目录；签名缺失 / 不符 / 未配置公钥一律拒绝更新。
- 差分包生成：`node desktop/scripts/make-blockmap-diff.js <oldDir> <newDir> <outDir> --from=<v1> --to=<v2>`，产出 `update.patch` + `update.delta.json`；清单 `diff` 填 `algorithm/from/descriptor/descriptor_sha256/patch/patch_sha256`。
- 卸载：默认保留 `%APPDATA%\CX-VoiceWorkStation`；需要连用户数据一起清理时显式传 `--clean-data`：

  ```powershell
  "C:\...\Uninstall CX-VoiceWorkStation.exe" /S --clean-data
  ```

- 打包边界（如实）：本机标准 `npm run dist` 曾阻塞在 electron-builder 拉取 winCodeSign 的符号链接权限；改用 `--dir` → rcedit 写图标/版本 → `--prepackaged` 等价产出 NSIS 与 portable（产物与哈希已记录）。**Authenticode 未签名**（无证书），Windows SmartScreen 可能提示未知发布者。

### Linux 桌面（AppImage / deb）

```bash
cd desktop && npm run dist:linux   # electron-builder --linux --publish never
```

- 产物：`CX-VoiceWorkStation-<ver>-x86_64.AppImage`、`CX-VoiceWorkStation-<ver>-amd64.deb`（安装到 `/opt/CX-VoiceWorkStation/`）、`linux-unpacked/`；`.desktop` 含 Name/Comment/Categories/StartupWMClass。
- 目标机需具备 CPython 3.13（含后端依赖）；缺失时主窗口给出 `apt install python3.13 python3.13-venv` 与 deadsnakes PPA 指引。Windows 便携运行时（`python/`、`wheelhouse/`）不注入 Linux 包。
- **GUI 未实跑**：本机 Windows + 无 DISPLAY，仅完成打包与静态校验（AppImage 解包、deb 清单与元数据、`desktop-file-validate`、`ldd`）；`ldd` 的 GUI 库缺失由 deb `Depends` 承接，需在目标发行版复验。

## 协议接入

### CXFC

- `GET /tools`（默认发现 core 6；`cxfc.tool_scope=full` 可发现 18）
- `GET /skills`、`POST /call`（始终全量分发 18 工具）
- 向 CX-O-SERVER `POST /api/cxfc/register` 注册并心跳（`config.default.json` 的 `cxfc.server_url` 可改）

### MCP

- HTTP：`POST /mcp`（`initialize` 返回 `Mcp-Session-Id`；`GET /mcp` SSE；`DELETE /mcp` 关会话）
- stdio：宿主配置命令 `start-mcp.bat`（或 `.venv\Scripts\python -m workstation.mcp.stdio_server`）
- 能力：18 tools / 3 prompts / 3 resources；未知会话 404；工具业务失败 `isError=true`

MCP 宿主配置示例（Trae / Claude Desktop 风格）：

```json
{
  "mcpServers": {
    "cx-voiceworkstation": {
      "command": "c:\\CX-VoiceWorkStation\\start-mcp.bat",
      "args": []
    }
  }
}
```

## 外部依赖

`config.default.json` 承载默认值，`config.json` 与环境变量可覆盖：

- `sovits_svc.models_dir` / `so_vits_svc_dir`（默认指向 `C:\CX-O\CXO-ModelStation`，缺失时模型列表为空、变声降级）
- `music.diffsinger_dir`、`music.diffsinger_python`（默认 `C:\CX-O\DiffSinger`，需外部 3.x 环境）
- `separation.demucs_engine_dir` / `audiosep_engine_dir`（项目内 `engines/`）
- `audio_edit.ffmpeg_path`（项目内 `tools/ffmpeg/bin/ffmpeg.exe`）

环境变量示例：`CXO_VWS_SINGING_ENGINE=mock`、`CXO_VWS_MCP_TOOL_SCOPE=core`、`CXO_VWS_MODELS_DIR=...`。

## 安全边界

- **无鉴权**：不提供账号 / 登录 / 权限体系，任何能访问端口的人即拥有完整操作能力。
- **默认回环**：桌面壳、systemd unit 与默认启动均绑定 `127.0.0.1`；Docker 容器内为 `0.0.0.0`，端口是否对外由使用者决定。
- **远程自担**：请勿直接暴露到不可信网络；远程部署的鉴权、TLS、防火墙与访问控制由使用者自行负责。
- **更新验签**：桌面更新清单必须通过 Ed25519 验签与 SHA256 校验；签名缺失、不符或未配置公钥一律拒绝更新。enginepack 同理（未签名默认拒绝，`--allow-unsigned` 显式放行；验签失败或哈希不符时一律拒绝安装）。
- **路径白名单**：引擎输入、模型与音色路径必须在白名单内（`data/input`、`data/voice_refs`、`data/music/songs`；模型限引擎目录与 `models_dir`），经 `realpath` 解析后必须落在允许根内，符号链接越界返回 400；`.cxvoice` / `.cxvoicelib` 导入拒绝绝对路径、`..`、盘符与包自覆盖。
- **凭据**：API Key 只存本地 `config.json`，不进日志；诊断包中的配置按键名脱敏。

## 故障排查

| 现象 | 排查方向 |
|------|---------|
| 引擎未就绪（`ready=false`） | 看 `GET /api/svc/engines` 的 `reasons[]` 与 `install_hint`：常见为缺少 `engines/<id>/engine.json`、venv 不可执行、入口或权重文件缺失、`sdk_version` 不兼容；安装后若仍显示未就绪，等待 60s 就绪缓存过期或重启服务 |
| 零样本引擎报缺音色（400） | 零样本必须给 `voice_ref_id` 或 `reference_audio_path`；音色卡需先建卡（参考音频 8–60s、44.1k mono） |
| 无 GPU 导致超时（504） | 零样本默认 900s；可把 `engine_params.timeout_seconds` 上调至 1800s，或改用 `--device cpu` + 短片段先试；也可先用 `sovits_svc` |
| 端口被占用 | 桌面壳会在 8200–8210 内自愈；服务态用 `netstat -ano` 配合 `findstr 8200` 定位占用进程，或修改 `server.port` / `desktop.port_range` / compose 端口映射 |
| 更新验签失败 | 拒绝更新是预期行为：确认 `updater.public_key` 已配置、清单 `signature` 由对应私钥生成、下载包 `sha256` 与清单一致；不要绕过验签 |
| 桌面启动提示无 Python | 解释器链为 `resources/python` → `.venv` → `vendor/python-3.13` → 系统 `python`（Linux 含 `python3.13` / `python3`），只接受 CPython 3.13；可先跑 `install-offline.bat` |
| enginepack 离线安装失败 | 先 `tools/verify_enginepack.py --pack ... --index ...` 单独校验；`--pubkey` 缺失、INDEX 未登记、逐文件哈希不符都会导致非 0 退出且不写 `engine.json` |
| 桌面日志 / 诊断 | 托盘「查看日志」或「导出诊断包…」；日志在 `%APPDATA%\CX-VoiceWorkStation\logs\app.log` |

## 测试

```bat
:: 后端全量（含 svc / 音色库 / enginepack / 桌面相关契约用例）
.venv\Scripts\python -m pytest -q
:: 本次新增能力子集
.venv\Scripts\python -m pytest tests\test_svc_api.py tests\test_svc_pipeline.py tests\test_voice_refs.py tests\test_install_svc_engine.py tests\test_enginepack.py -q
:: 离线包与迁移校验（enginepack 未交付时为 WARN，不伪造 PASS）
.venv\Scripts\python tools\verify_offline.py --no-smoke
.venv\Scripts\python tools\verify_migration.py
:: 前端
cd frontend && npm run typecheck && npm run test && npm run e2e && npm run build
:: 前端真实后端契约冒烟（默认 skip；需后端已在 8200 运行）
$env:VW_REAL_E2E="1"; $env:VW_BASE_URL="http://127.0.0.1:8200"; cd frontend; npm run e2e:real
:: 前端 Mock 回归（PowerShell）
$env:VITE_MOCK="1"; npx vitest run
:: 桌面壳（Electron 实测 / 更新器）
cd desktop && npm run test:e2e && npm run test:updater
:: 服务态
docker compose -f deploy/compose.yml config
docker build -t cx-vws-svc-test .
docker run --rm -p 8299:8200 cx-vws-svc-test
```

- **回归基线**（取数时间 **2026-11-29 13:5x**，命令见上方代码块；数字随代码变化，不要手抄旧值）：
  - 后端 `.venv\Scripts\python -m pytest tests/ -q --ignore=tests/e2e` → **981 passed / 2 skipped**（取数于 `current-note.md`「交付门禁当前态」；合流前须重跑确认）
  - 前端 `cd frontend; npm run typecheck` → **0 错误**；`npx vitest run` → **47 文件 / 350 用例全绿**
  - E2E `cd frontend; npx playwright test` → **24 passed / 5 skipped**（`e2e/real-contract.spec.ts` 默认 skip，仅 `VW_REAL_E2E=1` 且 `VW_BASE_URL` 指向运行中后端时才请求真实契约；已用运行中的 8200 后端实跑过 5 条断言，全通过）
  - 完整性清单 `MANIFEST.sha256` → **18863 条**（已按人类裁决纳入 `tests/` 与 `frontend/e2e/`；文件有改动后须重建，`--check` 才恢复一致）
  - **以上数字以 `current-note.md` 的「交付门禁当前态」为准，改动后需同步。**
- 历史回归证据落盘：`.trae/documents/test_reports/svc_dist_20261107/summary.json`（该文件记录的是 2026-11-07/08 交付批次现场：交付 venv 3.13 后端 747 passed / 2 skipped、系统 3.14 748 passed / 1 skipped、前端 147 tests、E2E 13 passed；**是历史快照，不代表当前基线**）。
- **未实跑项（不记 PASS）**：Linux 桌面 GUI、真实 Seed-VC / YingMusic 联网安装与推理、Windows Authenticode 签名、systemd 真实加载与 NSSM 真实安装、卸载 `--clean-data` 分支、真实（非 synthetic）enginepack 构建、干净机启动、开机自启注册表与首启向导自动化、Docker 最终源码重建。详见上述 `summary.json` 的 `not_executed` 段。

## 目录

```text
workstation/   FastAPI 后端（api / music / services / protocols / mcp / events / jobs / projects / audio）
               services/svc（引擎抽象与注册表）、services/voice_refs（音色库）
contracts/     契约唯一真相源（11 份契约 + README；含 svc-engine-manifest / voice-ref / enginepack-lock 1.0.0）
frontend/      React + Vite 前端（dist 入仓；含「音色库」Tab 与引擎选择器）
desktop/       Electron 桌面壳（Windows / Linux；不含业务逻辑）
deploy/        compose.yml、systemd unit、Windows 服务安装脚本
vendor/        离线 wheelhouse / npm cache / 字体 / 音色
data/          草稿、歌曲、上传、分离、工程、音色库（voice_refs）等运行数据
engines/       demucs / AudioSep（第三方）；seed-vc / yingmusic-svc 安装后生成，不入 git
dist/          enginepacks 离线介质输出目录（不入 git）
tools/         迁移/离线校验、ffmpeg、分离引擎安装、SVC 引擎安装与 enginepack 构建/校验
```
