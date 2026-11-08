# CX-VoiceWorkStation 桌面壳（Windows / Linux / Electron）

独立于 `frontend/` 的桌面外壳：负责把 Python 后端（`workstation.main:app`）作为子进程拉起、
管理端口与生命周期、提供托盘/日志/诊断/首启向导。**不含业务逻辑，不导入 `workstation` 包**。

## 快速开始

```powershell
cd desktop
npm install          # 首次会下载 Electron；网络受限时可设 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
npm start            # 开发模式启动桌面壳
```

首次启动会打开「首次启动向导」：环境体检 → 选择引擎 → 安装 → 进入工作站。
完成后标记写入 `%APPDATA%\CX-VoiceWorkStation\setup-complete.json`，之后直接进入主界面。

```powershell
npm run test:e2e     # Playwright + 本机 Electron（不会下载 Chromium）
npm run test:updater # 更新器端到端：本地静态源 + 验签 + 整包校验 + 回滚
npm run dist         # electron-builder（NSIS + portable，内嵌 resources/python 运行时）
```

## 打包产物（Windows）

`npm run dist` 输出到 `desktop/dist/`（已 gitignore）：

| 产物 | 说明 |
|------|------|
| `CX-VoiceWorkStation-Setup-<version>-x64.exe` | NSIS 安装器：`oneClick=false`、`perMachine=false`（单用户免管理员）、允许改安装目录 |
| `CX-VoiceWorkStation-<version>-portable-x64.exe` | portable 单文件，数据写入程序目录 `data/` |
| `win-unpacked/` | 未打包目录，便于本地验证 |

`extraResources` 注入（打包后位于 `<install>/resources/`）：`python/`（可移植 CPython 3.13 运行时，643MB）、
`wheelhouse/`（离线 wheels，157MB）、`workstation/`（后端）、`contracts/`、`frontend/dist/`、`tools/`、
`config.default.json`。整体 payload 约 800MB，超过 700MB 阈值，`electron-builder.yml` 默认
`compression: store`（打包快、产物大）；需要更小安装包时执行
`npm run dist -- --config.compression=normal`（或 `maximum`，耗时明显增加）。

> 说明：`tools/ffmpeg` 未打入安装包（体积原因），MP3 导出在缺失时降级；`engines/` 不打包，按首启向导/enginepack 安装。

## 打包产物（Linux）

`npm run dist:linux`（`electron-builder --linux --publish never`）输出到 `desktop/dist/`（已 gitignore）：

| 产物 | 说明 |
|------|------|
| `CX-VoiceWorkStation-<version>-x86_64.AppImage` | 单文件，`chmod +x` 后直接运行 |
| `CX-VoiceWorkStation-<version>-amd64.deb` | Debian/Ubuntu 安装包，安装到 `/opt/CX-VoiceWorkStation/` |
| `linux-unpacked/` | 未打包目录，便于本地验证 |

- `linux.category=AudioVideo`，`executableName=cx-voiceworkstation`；
  `.desktop` 含 Name/Comment/Categories/StartupWMClass（deb 位于 `/usr/share/applications/`，
  AppImage 按标准布局位于镜像根目录）。
- 跨平台 `extraResources`（`workstation/`、`contracts/`、`frontend/dist/`、`tools/`、`config.default.json`）
  随 Linux 包注入；**Windows 便携运行时 `python/`、`wheelhouse/` 仅在 `win.extraResources` 注入，Linux 包不含**。
- Linux 包要求目标机具备 CPython 3.13（含后端依赖）。缺失时主窗口错误页给出 apt/PPA 安装指引。
- 本机（Windows + Docker）仅完成构建与静态校验，**GUI 未实跑（无 DISPLAY）**；静态校验脚本见
  `desktop/scripts/validate-linux-package.sh`。

## 数据根

| 形态 | 数据根 |
|------|--------|
| 安装版（NSIS） | `%APPDATA%\CX-VoiceWorkStation`（`app.getPath('userData')`） |
| portable | `<portable exe 所在目录>\data`（检测 `PORTABLE_EXECUTABLE_DIR`） |
| 开发态 | `<项目根>\data` |

环境变量 `CXO_VWS_DATA_ROOT` 优先级最高（E2E/测试隔离用）。后端以 `CXO_VWS_DATA_ROOT` 接收该路径。

打包态（安装版/portable）首次启动会把数据根写入 `resources/config.json`（用户已有值优先），覆盖
`svc.data_root`、`svc.engine_root`、`music.songs_dir`、`audio_upload.input_dir`、`separation.separation_dir`、
`projects.data_dir`、`voice_library.data_dir`、`cover_analysis.voice_profiles_dir`、`sovits_svc.infer_output_dir`，
确保歌曲/上传/分离/工程/音色库/引擎都落在数据根，而不是程序目录（portable 的解压临时目录）。

## 进程与解释器

启动顺序与解释器链（每个候选都实跑一次版本探测，只接受 CPython 3.13）：

1. 打包资源 `resources/python/python.exe`（由 `extraResources` 注入，仅 Windows）
2. 项目 `.venv\Scripts\python.exe`
3. `vendor\python-3.13\python.exe`
4. 系统 `python`

Linux 侧链路（同样只接受 CPython 3.13）：

1. 打包资源 `resources/python/bin/python3`（当前 Linux 包不含 Windows 运行时，通常不存在）
2. 项目 `.venv/bin/python`
3. `vendor/python-3.13/bin/python3`
4. 系统 `python3.13`
5. 系统 `python3`（版本不符会被拒绝）

全部不可用时，主窗口显示可读错误页（列出每个候选的失败原因），不会静默退出；Linux 额外给出
`apt install python3.13 python3.13-venv` 与 deadsnakes PPA 指引。

后端启动参数固定如下（单 worker）：

```text
<python> -m uvicorn workstation.main:app --host 127.0.0.1 --port <port> --workers 1
```

注入环境变量：

| 变量 | 值 |
|------|----|
| `PYTHONPATH` | 项目根 |
| `CXO_VWS_DATA_ROOT` | 默认 `<项目根>\data`（可用同名环境变量覆盖） |
| `CXO_VWS_ENGINE_ROOT` | 默认 `<项目根>\engines` |
| `CXO_VWS_DESKTOP_INSTANCE_ID` | 桌面壳实例 id（供 `/health` 握手的预留标记） |
| `PYTHONUNBUFFERED` / `PYTHONIOENCODING` | `1` / `utf-8` |

## 端口与实例握手

- 端口范围：`config.default.json` 的 `desktop.port_range`（默认 `8200–8210`）。
- 逐个探测 TCP；端口被占用时再请求 `GET /health`：
  - 响应含 `instance_id` 且与本机 `instance-id.txt` 一致 → **复用**该实例（不重复 spawn）；
  - 响应不含 `instance_id`（当前后端版本）→ 回退比对 `<userData>/instance.json` 的 pid 是否存活且端口一致，匹配则复用；否则跳到下一个端口；
  - 全部端口被外部程序占用 → `DEAD` + 可读诊断（提示释放端口）。

> 说明：`workstation/main.py` 的 `/health` 当前只返回 `status/service/name/version`，未返回
> `instance_id`。按本任务边界（不改后端）桌面壳实现了双路径握手：有 `instance_id` 时严格比对，
> 没有时使用本机 pid 记录回退。后端补该字段后无需改桌面壳逻辑。

## 状态机与崩溃恢复

```text
STARTING ──健康检查通过──> READY ──连续 3 次健康检查失败──> DEGRADED ──> 重启
    ^                                                              │
    └──────────────── 退避 1 / 2 / 4 / 8s ─────────────────────────┘
DEGRADED/进程异常退出 ── 60s 内累计 3 次重启 ──> DEAD（熔断，展示诊断页）
```

- 就绪判定：`/health` 返回 200 且 `status=healthy`（最长等待 90s，轮询 800ms）。
- 运行期监控：每 5s 探一次，连续 3 次失败按崩溃处理。
- 熔断后不再自动重启；托盘菜单可「重启后端」或查看日志/导出诊断。

## 日志、诊断与数据

| 项 | 位置 |
|----|------|
| 日志目录 | `%APPDATA%\CX-VoiceWorkStation\logs\`（可用 `CXO_VWS_DESKTOP_HOME` 覆盖） |
| 当前日志 | `app.log`（含桌面壳与后端 stdout/stderr，格式 `[时间] [级别] [耗时] [来源] 内容`） |
| 轮转 | 单文件 10MB，保留 5 份（`app.log.1 … app.log.5`） |
| 运行数据 | 安装版 `%APPDATA%\CX-VoiceWorkStation`；portable `<exe 目录>\data`；开发态 `<项目根>\data` |
| 实例标记 | `<userData>\instance-id.txt`、`instance.json` |
| 首启标记 | `<userData>\setup-complete.json` |

诊断包（托盘「导出诊断包…」/ 状态页 / 日志窗口）为单个 JSON，包含：

- 版本：应用、Electron、Chromium、Node、平台/架构；
- 路径：项目根、桌面数据目录、数据根、引擎根、日志文件；
- 后端状态机快照（含最后错误、解释器来源）；
- 环境体检（解释器链明细、磁盘、GPU(nvidia-smi)、ffmpeg、端口）；
- 脱敏后的 `config.default.json + config.json` 合并结果（键名命中
  `password/secret/token/api_key/credential/auth` 一律替换为 `***`）；
- 末 2000 行日志。

## 托盘与开机自启

- 关闭窗口 → 隐藏到托盘（默认，`desktop.tray=true`）；托盘菜单：状态、显示主窗口、打开工作站界面、
  查看日志、导出诊断包、开机自启、版本、退出。
- 开机自启使用 `app.setLoginItemSettings({ openAtLogin, path, args })`（开发模式指向
  `electron.exe` + 应用目录；安装包模式指向 exe 本身）。

## 退出与残留清理

1. 先取消进行中的引擎安装（结束进程树）；
2. 对后端 pid 发送 `SIGTERM`，等待 3 秒；
3. 仍未退出 → Windows 执行 `taskkill /PID <pid> /T /F`；
4. 进程 `exit` 事件内再兜底一次 `taskkill /T /F`，确保 uvicorn 不残留。

## 首启向导

- 独立页面 `renderer/setup.html`，与主窗口分离；
- 环境体检：解释器、磁盘、GPU（`nvidia-smi` 可选）、ffmpeg、8200–8210 端口；
- 引擎选择：`sovits_svc`（内置，无需安装）/ `seedvc` / `yingmusic`；
- 镜像（hf / modelscope / none）与设备（auto / cuda / cpu）；
- 安装调用 `python tools/install_svc_engine.py --engine <id> --mirror <m> --device <d> --json-events`，
  逐行 JSON 事件流式展示；「取消安装」结束整棵进程树；失败退出码与错误信息直接展示；
- 完成后写首启标记并进入主界面。

## 环境变量（开发/测试）

| 变量 | 用途 |
|------|------|
| `CXO_VWS_ROOT` | 覆盖项目根（默认 `desktop/..`） |
| `CXO_VWS_DESKTOP_HOME` | 覆盖桌面数据目录（测试隔离用） |
| `CXO_VWS_DESKTOP_PORTS` | 覆盖端口范围，如 `8390-8400` |
| `CXO_VWS_DESKTOP_SKIP_SETUP=1` | 跳过首启向导（E2E 用） |
| `CXO_VWS_DESKTOP_RESTART_BACKOFF` | 覆盖崩溃重启退避（秒），如 `0` 或 `0,0,0`；默认沿用 `desktop.restart.backoff_seconds` |
| `CXO_VWS_DESKTOP_RESTART_MAX` | 覆盖熔断阈值（`window` 内允许的重启次数），默认 `desktop.restart.max_retries`（3） |
| `CXO_VWS_DESKTOP_RESTART_WINDOW` | 覆盖熔断统计窗口（秒），默认 `desktop.restart.window_seconds`（60） |
| `CXO_VWS_DATA_ROOT` / `CXO_VWS_ENGINE_ROOT` | 覆盖后端数据根 / 引擎根 |

> 三个 `CXO_VWS_DESKTOP_RESTART_*` 变量仅供自动化测试缩短退避与观察窗口，未设置时行为与 `config.default.json` 完全一致。

## 测试

`desktop/e2e/desktop.spec.ts`（Playwright `_electron.launch`，串行 1 worker，共 7 个用例，
其中托盘交互显式 SKIP）：

| # | 用例 | 断言要点 |
|---|------|---------|
| 1 | 桌面壳启动后端、关窗入托盘、退出无残留 | 窗口标题、`READY`、`/health` 200+`healthy`、关窗后窗口隐藏且后端存活、`app.close()` 后端口不可达且无 uvicorn 残留 |
| 2 | 单实例 | `app.hasSingleInstanceLock()=true`；第二个实例退出（`electron.launch` 失败或应用自行关闭）；`second-instance` 触发后已有窗口重新显示；后端 pid/端口不变、进程根数=1 |
| 3 | 端口占用自愈 | 测试内用 `net` 在 8200 起一个返回非本应用 `/health` 的占位服务；应用选 8201–8205；服务进程是本次 spawn pid 的后代；占位服务未被误杀 |
| 4 | 崩溃重启 | `taskkill /T /F` 杀掉后端进程树；新 pid 回到 `READY`，`/health` 恢复；日志含 `状态切换 DEGRADED`、`后端进程退出`、`第 1 次重启将在 0s 后进行` |
| 5 | 熔断 | 连续 4 次崩溃（3 次重启后熔断）进入 `DEAD`（detail=`熔断`）；10s 内不再拉起后端；主窗口展示本地诊断页；日志含 `触发熔断` |
| 6 | 日志与诊断 | `app.log` 存在且含启动行、`状态切换 READY`、`[backend]` 行与时间戳格式；直接调用 `lib/diagnostics` 的 `buildDiagnostics`/`redact`/`writeDiagnostics`，断言返回路径、文件存在、密钥字段脱敏 |
| 7 | 托盘图标点击/右键菜单 | **SKIP**：无人值守会话无法定位并点击 Windows 系统托盘图标；关窗入托盘行为由用例 1 覆盖 |

- 测试使用独立 `CXO_VWS_DESKTOP_HOME` 与 8390–8400 / 8410–8420 / 8200–8205 / 8430–8440 / 8450–8460 / 8470–8480
  端口段，不污染本机数据与服务；每个用例结束恢复仓库根 `config.json`。
- 用例 4/5 通过 `CXO_VWS_DESKTOP_RESTART_BACKOFF=0`（用例 5 另设 `..._MAX=3`、`..._WINDOW=120`）缩短退避；
  计数与熔断逻辑本身未改动。
- 文本证据落盘：`.trae/documents/test_reports/desktop_e2e_extended_<date>.log`（可用 `CXO_VWS_E2E_LOG` 覆盖路径）。
- 已知差异（不改后端约束）：`workstation/main.py` 的 `/health.instance_id` 是进程内 `uuid4`，不读取
  `CXO_VWS_DESKTOP_INSTANCE_ID`，因此**不等于**桌面壳 `instance-id.txt`。桌面壳的「本应用实例」判定在
  `instance_id` 存在时严格比对会失败并跳到下一个端口（不会误复用外部服务）；E2E 的归属判定改用
  「`/health.pid` 是本次 spawn pid 的后代」。后端读取该环境变量后桌面壳握手逻辑无需改动。

## 更新器

`lib/updater.js` 为自研轻量更新器（不依赖 electron-updater）：

- 清单：`{schema:"cx-vws-update/1", version, channel, url, sha256, signature, files[], diff}`；
  `signature = base64(Ed25519(canonicalJson(清单去掉 signature)))`，公钥来自
  `config.default.json` 的 `updater.public_key`（PEM）。签名缺失/不符/未配置公钥一律拒绝。
- 通道：`updater.channel = stable | beta`；stable 只接受 stable 清单，beta 同时读取 beta 与 stable 并取较高版本。
- 更新源布局（静态服务器即可）：

  ```text
  <feed_url>/stable/latest.json
  <feed_url>/stable/<payload>.tar.gz
  <feed_url>/beta/latest.json
  ```

- 流程：`check()` → `download()`（流式 SHA256 校验）→ 退出应用后 `apply()`。
  `apply()` 顺序：解包到 staging → 按 `files[]` 逐文件校验 → 备份当前版本目录（默认
  `<userData>\updates\backups\<version>-<时间>-<随机>`，跳过数据目录）→ 替换 → 迁移 `config.json`
  （以新版 `config.default.json` 为基线、用户值优先）→ 失败自动回滚并恢复数据目录。
- `rollback()` 默认读取 `<backupRoot>/last.json` 回到上一版本；`data/` 等 `preserve` 项从当前版本复制回来。
- 限制：Windows 下运行中的安装目录无法整体替换，`apply()/rollback()` 需由应用退出后的更新流程调用
  （本次交付为库 + `desktop/scripts/test-updater.js` 脚本化实测）；portable 模式建议直接下载新版
  portable 包替换。整包解压在内存中完成（`zlib.gunzipSync` + tar 解析），适合 <1GB 更新包；
  更大包后续可改为流式解包。

IPC：`bootstrap:check-update`、`bootstrap:download-update`（preload 暴露为 `checkUpdate` / `downloadUpdate`）。

## 卸载

- NSIS 默认**保留** `%APPDATA%\CX-VoiceWorkStation`（`deleteAppDataOnUninstall: false`）。
- 需要连用户数据一起清理时，显式传 `--clean-data`：

  ```powershell
  "C:\...\Uninstall CX-VoiceWorkStation.exe" /S --clean-data
  ```

  自定义钩子见 `assets/installer.nsh`（仅在该参数存在时 `RMDir /r "$APPDATA\CX-VoiceWorkStation"`）。

## 故障排查

| 现象 | 排查 |
|------|------|
| 启动即显示「未找到可用的 CPython 3.13 解释器」 | 运行 `install-offline.bat`，或安装 Python 3.13；确认 `.venv\Scripts\python.exe` / `vendor\python-3.13\python.exe` 存在 |
| 状态 `DEAD`，提示端口全部占用 | `netstat -ano | findstr :8200` 找到占用进程；或修改 `desktop.port_range` |
| 后端反复重启直至熔断 | 托盘「查看日志」，重点看 `[backend]` 行；也可导出诊断包 |
| 托盘图标不显示（Windows 溢出区） | 展开任务栏隐藏图标区；托盘菜单仍可操作 |
| 安装引擎失败 | 向导内查看退出码与错误；`--mirror modelscope` 重试；下载缓存会复用 |
| 关闭后仍有 python 进程 | 正常路径不会出现；可导出诊断包，用 `taskkill /PID <pid> /T /F` 清理并反馈 |
| `npm install` 下载 Electron 失败 | 重试一次；或设置 `ELECTRON_MIRROR` 后重装 |

## 目录

```text
desktop/
├── main.js               # 主进程：单实例/托盘/窗口/自启/IPC/生命周期
├── preload.js            # 唯一暴露 window.bootstrap
├── lib/
│   ├── config.js         # config.default.json + config.json + env
│   ├── python.js         # 解释器链与 3.13 校验
│   ├── ports.js          # TCP 探测 + /health
│   ├── backend.js        # spawn/状态机/退避重启/熔断/退出清理
│   ├── logger.js         # 10MB×5 轮转日志
│   ├── diagnostics.js    # 体检 / 脱敏 / 诊断包
│   ├── updater.js        # 清单验签 / 整包校验 / 备份 / 回滚 / config 迁移
│   └── installer.js      # install_svc_engine.py --json-events 流式驱动
├── renderer/             # 状态页 / setup.html 向导 / 日志页
├── assets/               # 占位图标 + installer.nsh（卸载 --clean-data 钩子）
├── scripts/make-icon.js
├── scripts/test-updater.js      # 更新器端到端实测（本地静态源）
├── scripts/test-uninstall.ps1   # NSIS 静默安装/卸载实测
├── e2e/desktop.spec.ts
├── playwright.config.ts
└── electron-builder.yml  # NSIS(perMachine=false) + portable + extraResources 运行时
```
