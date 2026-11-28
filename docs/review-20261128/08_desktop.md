# 08 桌面端（Electron）只读审查报告

- 审查日期：2026-11-28
- 审查范围：Electron 主进程与 preload、后端进程管理、更新器/差分、安装器、路径与配置、首帧加载重试、日志、跨平台分支
- 审查方式：静态阅读（未修改任何源码；未运行打包态安装/更新实跑）
- 审查文件：`desktop/main.js`、`preload.js`、`lib/{backend,updater,blockmap,python,ports,config,diagnostics,installer,logger,ui-load-retry}.js`、`renderer/{setup,status,log}.js + 3 个 html`、`scripts/{test-updater,test-ui-load-retry,make-blockmap-diff,make-icon}.js`、`package.json`、`electron-builder.yml`、`assets/installer.nsh`、`e2e/desktop.spec.ts`（抽样断言）

---

## 一、结论摘要

整体判断：**桌面壳的"基线安全配置"是正确的（contextIsolation/sandbox/nodeIntegration=false/无 remote/本地页有 CSP），进程状态机与首帧重试的工程化程度高于一般项目；风险集中在两处——(1) 主窗口以 HTTP 源加载界面并携带特权 preload 桥，(2) 更新器的校验前置条件存在"未配置即跳过"的可降级路径。**

- **P0 × 1**：主窗口加载 `http://127.0.0.1:<port>/ui/`（网络源），同时挂载了能 `spawn` Python 的 preload 桥，而该页**没有任何 CSP**、IPC 处理器**不校验发送方**。一旦前端出现 XSS，或本机存在端口抢占（探针与 bind 之间存在 TOCTOU），攻击者即可获得"启动任意 Python 子进程 + 退出应用 + 重启后端"的能力。
- **P1 × 7**：更新器 `apply()` 在公钥为空时**完全跳过验签**且整包 sha256 与 files 清单均为可选（无任何完整性锚点）；`apply()` 无降级保护；blockmap 差分未绑定当前安装版本；替换阶段非原子且无启动自愈（断电即坏）；`gunzipSync` 全量入内存无上限；Windows 退出路径的 `taskkill /T` 分支实际上永不执行（孙进程残留）；安装版数据根锚定依赖写入 `resources/config.json`，写失败后静默回退。
- **P2 × 16 / P3 × 6**：安装器 spawn 失败后永久锁死、主进程同步探测阻塞首启向导、重试耗尽后不自动恢复、日志与诊断包未脱敏、更新无并发锁/https 强制/清理配额、`openDir` 实际不打开目录、portable 更新目标错误等。

与 AGENTS.md §7.6"未实跑项不得记 PASS"一致：本报告所有结论均标注为**静态推演**，真实打包态安装/更新/回滚链路未实跑。

---

## 二、问题清单

> 严重度定义：**P0** = 可直接放大为代码执行/不可逆损坏；**P1** = 高概率造成安全失效、安装目录损坏或数据丢失；**P2** = 功能性缺陷、可被利用的弱面、明显体验/运维退化；**P3** = 健壮性与可维护性问题。

### P0

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P0 | `desktop/main.js:357-367`、`desktop/main.js:181-189`、`desktop/preload.js:16-50`、`desktop/main.js:551-685` | **主窗口以 HTTP 网络源加载应用界面，且该页面持有特权 preload 桥；页面无 CSP；IPC 不校验发送方** | `navigateToUi()` 把主窗口导航到 `http://127.0.0.1:${port}/ui/`（`main.js:365`），而窗口在 `createBrowserWindow()` 里固定挂载 `preload: preload.js`（`main.js:182`）。该 preload 暴露 `installEngine`（→ `spawn(python, ['tools/install_svc_engine.py', '--engine', <渲染层任意字符串>, ...])`，`installer.js:34-56`）、`quit`、`restartBackend`、`openDir`、`logTail`（`preload.js:16-50`）。所有 `ipcMain.handle` 均未校验 `event.senderFrame.url`（`main.js:552-684` 全文无 sender 校验）。而 `frontend/dist/index.html:1-11` 与 `workstation/main.py:163` 的 `StaticFiles` 挂载**均未设置任何 CSP**（全仓 `Content-Security-Policy` 仅出现在 `desktop/renderer/*.html` 三个本地页）。`will-navigate` 白名单为"任意 localhost 端口"（`main.js:167-172`），端口抢占/跳转后同样继承此桥。 | ① 主窗口改用 `file://` 或自定义 `app://` 协议承载前端产物，避免网络源；② 若必须用 HTTP，则在 `onHeadersReceived` 注入严格 CSP 并给主窗口使用**另一个不含特权方法的 preload**（只读状态），把特权 IPC 限制在本地 `file://` 页面；③ 所有 `ipcMain.handle` 增加 `event.senderFrame.url` 白名单校验（仅 `file://.../renderer/` 与固定 `127.0.0.1:<port>/ui/`）；④ `installEngine` 对 `engine/mirror/device/cacheDir` 做枚举与路径白名单校验。 |

### P1

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P1 | `desktop/lib/updater.js:664-676`、`desktop/lib/updater.js:550-559`、`desktop/lib/updater.js:679-694` | **`apply()` 在未配置公钥时完全跳过验签，且整包 sha256 与 `files` 清单都是可选的 → 无任何完整性锚点** | `_validateApplyManifest()` 只在 `if (this.publicKey)` 时才验签（`updater.js:669`）；`apply()` 的整包校验写成 `if (manifest.sha256)`（`updater.js:550`）；`_verifyManifestFiles()` 对空 `files` 数组返回 `null` 即通过（`updater.js:680-693`）。`config.default.json:144-148` 中 `updater.public_key` 默认就是 `""`，`main.js:719-729` 原样传入。此时只要攻击者能触达 `apply()`（库 API / 外部更新脚本 / 任意能写 `config.json` 者改公钥），即可无签名安装任意 payload。单测 `test-updater.js:308-319` 只断言了"无公钥时 check 被拒"，**未覆盖无公钥时 apply 的行为**，因此该缺口未被测试暴露。 | ① `_validateApplyManifest()` 改为硬性要求公钥与签名（无公钥即 `SIGNATURE_INVALID` 直接拒绝）；② `sha256` 与 `files` 改为必填并纳入签名校验；③ 补一条单测：无公钥 + 合法哈希的 manifest 必须被 `apply()` 拒绝。 |
| P1 | `desktop/lib/updater.js:664-676`、`desktop/lib/updater.js:697-795` | **`apply()/applyDelta()` 无降级（downgrade）保护** | 只有 `check()` 里做了 `compareVersions(candidate.version, this.appVersion) <= 0` 的过滤（`updater.js:378`）；`_validateApplyManifest()` 仅 `parseVersion` 校验格式（`updater.js:665-668`），从不与 `this.appVersion` 比较。因此 `apply(pkg, manifestWithVersion001)` 能成功把应用替换为旧版（可被用于回滚攻击以命中旧漏洞）。 | 在 `_validateApplyManifest()` 增加 `compareVersions(manifest.version, this.appVersion) > 0` 的强制校验（回滚只允许走 `rollback()` 且需显式确认）。 |
| P1 | `desktop/lib/updater.js:625-631` | **blockmap 差分未绑定"当前安装版本"** | 只比较 `descriptor.from` 与 `manifest.diff.from` 两者是否一致（`updater.js:625`），从不校验 `manifest.diff.from === this.appVersion`。默认块哈希不匹配会失败，但同一文件内容在跨版本间大量不变时存在"用错误基线拼出正确哈希"的可能，语义上缺失来源绑定。单测 `test-updater.js:588-627` 用的正是"descriptor.from 与 manifest.from 不一致"这个更弱的场景。 | 增加 `manifest.diff.from` 与 `this.appVersion` 的强一致校验（`DELTA_SOURCE_MISMATCH`），失败自动回退整包路径。 |
| P1 | `desktop/lib/updater.js:728-747` | **整包替换非原子：`rename` 后进程中断即安装目录不可用，且无启动自愈** | 顺序为 `fs.renameSync(appDir, oldDir)` → `mkdirSync(appDir)` → 逐项 `cpSync(staging → appDir)`（`updater.js:728-741`）。进程内异常有回滚（`742-746`），但断电/被强杀时 `appDir` 只剩部分文件，`oldDir`（`${appDir}.update-old-<pid>`）原样滞留，**下次启动没有任何扫描或恢复逻辑**（`main.js` 全文无 `.update-old-` 处理）。备份虽在 `backupRoot`，但需人工调用 `rollback()`。 | ① 改为"staging 完整就位 → 单次原子 rename 换目录"（新旧目录并行，避免"先删后拷"）；② 应用启动时扫描 `*.update-old-*` / `*.rollback-*`，检测到 `appDir` 缺 `package.json` 时自动回灌并写日志；③ `apply` 前后写 `apply-journal.json` 标记状态。 |
| P1 | `desktop/lib/updater.js:165-167`、`desktop/lib/updater.js:570-571` | **整包解压全量入内存，且无解压后大小上限 → OOM / 压缩炸弹** | `const buffer = zlib.gunzipSync(fs.readFileSync(archivePath))` 一次性把压缩包与解压结果全部驻留内存；`electron-builder.yml:9-12` 注明运行时规模达 800MB 级（`vendor/python-3.13` 643MB + wheelhouse 157MB）。更新包若包含运行时，`gunzipSync` 后需要数 GB 堆，主进程必然 OOM；同时无 `maxOutputLength`，恶意包可构造极小压缩比炸弹。（注：`updater.js:20-21` 声明的当前交付只有库+脚本，未接入 GUI 应用路径，故影响集中在 CLI/脚本侧。） | ① 改用流式 `zlib.createGunzip()` + `tar-stream` 增量解析写盘；② 设置 `maxOutputLength` 与累计解压字节上限（如 3GB）并在超限时中止清理；③ 解压前用 `statSync` 校验包体积与 manifest 声明的 size。 |
| P1 | `desktop/lib/backend.js:465-481`、`desktop/lib/backend.js:52-66` | **Windows 退出时 `SIGTERM` 直接杀死子进程，`taskkill /T /F` 分支实际上永不执行 → 孙进程残留** | `stop()` 先 `process.kill(pid, 'SIGTERM')`（`backend.js:468`），而 Node 在 Windows 上对所有信号均走 `TerminateProcess`（硬杀），父进程立即消失；随后 `while (... && isPidAlive(pid))` 立刻为假，`if (isPidAlive(pid)) killProcessTreeSync(pid)`（`backend.js:476-480`）**永远不进入**。后端在运行期派生出的 ffmpeg/fluidsynth/引擎 Python 子进程因此成为孤儿。`process.on('exit')` 兜底（`main.js:757-759`）调用的是同一个 `taskkill /T`，但此时父 pid 已死，`/T` 找不到树根。 | ① Windows 上把 `taskkill /PID <pid> /T /F` 作为**首选**（先树杀再判断），而不是失败兜底；② 或改用 Job Object（`windowsHide` + 作业对象）把子进程树绑定到主进程生命周期；③ 退出时按 `instance.json` 记录的 pid 再补一次树杀。 |
| P1 | `desktop/main.js:101-130`、`desktop/main.js:88-94` | **安装版把数据根锚定写进 `resources/config.json`；写失败后静默回退相对路径** | `applyPackagedDataPaths()` 向 `path.join(projectRoot,'config.json')`（打包态即 `<install>/resources/config.json`）写入绝对路径；catch 分支仅 `logger.error('写入打包态配置失败（沿用默认相对路径）')`（`main.js:126-129`）。当用户把 `allowToChangeInstallationDirectory`（`electron-builder.yml:77`）选到 `C:\Program Files` 等非用户可写目录、或系统策略限制时，后端会按相对路径把 `songs/input/projects/separation` 落到只读的 `resources/` 下，运行期写盘失败（代码注释 `main.js:96-99` 自述了这一风险但没有兜底）。 | ① 打包态把用户配置与数据根统一改写到 `app.getPath('userData')`（如 `<userData>/config.json`）并通过环境变量传给后端；② 写失败时**降级到 userData 副本**而不是继续用相对路径；③ 启动后校验 `config.dataRoot` 可写（试写临时文件），失败即进入状态页并给出可操作提示。 |

### P2

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P2 | `desktop/lib/installer.js:77-88`、`desktop/lib/installer.js:27-33` | 安装器 spawn 失败后永久锁死 | `child.on('error')` 只记日志并 emit，**不清空 `this.child`**；而 `spawn` 失败（如 python 不存在）只触发 `error`，**不触发 `exit`**，`this.child = null` 只写在 `exit` 回调里（`installer.js:83`）。之后每次 `start()` 都抛"已有安装任务在进行中"（`installer.js:28-30`），直到应用重启。 | 在 `error` 回调中同样 `this.child = null` 并 emit `process_exit{code:-1}`；`start()` 时若 `this.child && this.child.exitCode !== null` 则视为陈旧并重置。 |
| P2 | `desktop/lib/python.js:56-88`、`desktop/lib/python.js:95-110`、`desktop/lib/diagnostics.js:49-97`、`desktop/lib/ports.js:107-115` | 主进程内大量同步阻塞探测 | `resolveInterpreter()` 对每个候选执行 `spawnSync(..., {timeout: 20000})`（`python.js:62`），Windows 链最多 4 个候选 = **最坏 80s 同步阻塞**；`gpuInfo()` / `ffmpegInfo()` 各 `spawnSync` 5s（`diagnostics.js:49-53`、`74-90`）；`inspectPorts()` 对 11 个端口串行 `probeTcp`（700ms 超时，`ports.js:10-25`）。`bootstrap:env-check` IPC（`main.js:554-557`）会把这些串起来，首启向导点"重新体检"时主进程可卡数十秒（tray/菜单/IPC 全部无响应）。 | ① 解释器探测改 `execFile` 异步并并发探测候选；② 环境体检放到 `utilityProcess`/worker，或至少分段 `await` 让出事件循环；③ 端口探测并发执行并缩短超时。 |
| P2 | `desktop/main.js:262-272`、`desktop/main.js:451-460` | 首帧重试耗尽回退状态页后，若 READY 已先行发出则不再自动恢复 | `did-fail-load` 在 `plan.action === 'status-page'` 时清空 `pendingUiUrl` 并 `loadStatusPage()`（`main.js:269-271`）；唯一的自动再导航来自 `handleState()`，而它只在 `state` **变化**时触发（`main.js:444-459`）。若 `READY` 在重试耗尽（约 0.9s 内 4 次失败）之前就已广播，则用户会停留在状态页，只能手点"打开工作站界面"。E2E 用例 9 只拦截了第一次请求，未覆盖"连续失败且 READY 已发出"的组合。 | 回退状态页时启动一个"每 2s 探测 `/ui/` 是否可用则自动导航"的收尾定时器，或在状态页提供自动重试倒计时；并补一条 E2E 覆盖该组合。 |
| P2 | `desktop/main.js:238-247` | "首帧成功"判定只看 `#root` 是否存在，SPA 运行时白屏仍记成功 | `executeJavaScript('Boolean(document.getElementById("root"))')` 为真即 `markUiLoaded()`（`main.js:239-251`）。Vite 的 `index.html` 恒含 `<div id="root"></div>`（`frontend/dist/index.html:14`），所以即使 JS 加载失败、React 挂载失败，仍会被计为"3 秒直达主界面"，并写日志（影响启动指标可信度）。 | 改为等待应用自定义就绪信号（如 `window.__APP_READY__` 或 `data-app-ready` 属性），超时再判定失败；`did-finish-load` 里轮询若干次而非单次检查。 |
| P2 | `desktop/lib/backend.js:266-282`、`desktop/lib/diagnostics.js:160-186`、`desktop/lib/logger.js:56-66` | 日志与诊断包存在敏感信息外泄面 | 后端 stdout/stderr 逐行原文入日志（`backend.js:274`、`278`）；安装器把 `安装事件：{原始 JSON 行}` 全量落盘（`installer.js:108`）；诊断包 `logs: logger.tail(2000)` 未做任何脱敏（`diagnostics.js:184`），`paths` 里直接带 `projectRoot/desktopHome/dataRoot`（`diagnostics.js:174-180`，含 `C:\Users\<用户名>`）。`redact()` 只按**键名**脱敏（`diagnostics.js:136-149`），值内嵌 token（如带签名参数的下载 URL）不会被处理。用户导出诊断包发给他人即泄露用户名与可能的凭据。 | ① 诊断包输出前对 `logs` 与 `paths` 做正则脱敏（token/`Bearer`/`api_key=`/用户名段替换）；② 后端日志在写入前过滤 `key|token|secret` 模式；③ 安装事件只落已解析的允许字段，不落 `raw`。 |
| P2 | `desktop/lib/updater.js:259-260`、`desktop/lib/updater.js:411-417`、`desktop/lib/updater.js:700-703` | 更新包/备份/下载无配额与清理 | `downloadDir`、`backupRoot` 只创建不清理；每次 `apply` 都新增一个 `${version}-${stamp}-<rand>` 备份目录（`updater.js:700-703`），失败回滚后也不释放。800MB 级包体下，几次更新即可占满用户盘（`apply` 还额外复制两份全目录：`staging` 与 `backupDir`）。 | 增加保留策略（如仅保留最近 2 份备份、下载目录仅保留当前版本）；`apply` 成功后清理旧备份与 `downloads`；在体检里增加"更新缓存占用"并提示。 |
| P2 | `desktop/lib/updater.js:281-294`、`desktop/lib/updater.js:422` | 更新源未强制 HTTPS | `_fetchJson()` / 下载直接 `fetch(url)`（`updater.js:282`、`422`），未校验协议；`feed_url` 与 `manifest.url` 均可是 `http://`。虽然签名可保内容完整性，但 manifest 的 `url` 会直接把用户流量引向明文通道，且 `channel` 回退逻辑（`updater.js:275-279`）会同时请求 beta/stable 两个源。 | 强制 `https:`（localhost 除外），或在非 HTTPS 时显式告警并要求用户确认。 |
| P2 | `desktop/lib/updater.js:406-454` | 更新流程无并发锁、无进度上报 | `download()` 直接写 `${version}-${basename}`（`updater.js:416-417`），两次并发调用会写同一路径，靠 sha256 事后发现失败但不阻止破坏；`progress` 只累计字节数（`updater.js:418`），没有对外 `emit`/回调，渲染层也无进度显示。 | 增加 `this.busy` 互斥 + 唯一临时文件名（`.part`）+ 完成后 `rename`；增加 progress 回调并接入 UI。 |
| P2 | `desktop/main.js`（全文无 `setPermissionRequestHandler`） | 未接管 session 权限请求，默认放行 | `applySecurityPolicy()` 只处理 `setWindowOpenHandler`/`will-navigate`（`main.js:159-174`），未设置 `session.setPermissionRequestHandler`。Electron 默认对 media/geolocation/notifications 等请求不做拒绝，主窗口加载的又是 HTTP 源页面。 | 增加 `setPermissionRequestHandler`，除必要项（如 `media` 的 audio 播放不需要授权）外一律 deny，并记录日志。 |
| P2 | `desktop/main.js:167-172` | `will-navigate` 白名单覆盖**所有** localhost 端口 | `/^https?:\/\/(127\.0\.0\.1|localhost):/i` 前缀匹配无端口约束（`main.js:169-170`），任何本机服务页面都会被允许加载进同一个带 preload 的窗口（与 P0 复合）。 | 白名单收紧到"当前后端端口"这一精确 origin，其它 localhost 一律 `shell.openExternal`。 |
| P2 | `desktop/main.js:605-620`、`desktop/renderer/status.js:65`、`desktop/renderer/setup.js:184` | "打开数据目录 / 打开日志目录"按钮实际不打开目录 | IPC 处理器只 `mkdirSync` 并 `return {ok:true, path}`（`main.js:612-619`），**没有调用 `shell.openPath`/`showItemInFolder`**（全仓 grep 无 `openPath`）；渲染层也不使用返回的 path（`status.js:65`、`setup.js:184`、`log.js:33`）。功能形同虚设。 | 在 IPC 内调用 `shell.openPath(target)` 并返回其结果；或在渲染层提示"目录路径已复制"。 |
| P2 | `desktop/main.js:719-729`、`desktop/electron-builder.yml:87-88` | portable 版更新目标错误（待验证运行态） | updater 的 `appDir` 取 `path.dirname(process.resourcesPath)`（`main.js:720`）。portable target 由 electron-builder 解压到 `%TEMP%\<随机目录>` 运行，`resourcesPath` 即在该临时目录内，因此 `apply()` 的替换对象是临时解压目录，对用户可见的 portable exe 无任何作用（且 `preserve: ['data']` 的语义也随之失真）。 | portable 模式下禁用 `apply`，或改为"下载更新包到 exe 同级 `updates/` 并提示用户替换"；并在 UI 上明确 portable 不支持在线更新。 |
| P2 | `desktop/lib/backend.js:60-62`、`desktop/main.js:490-501`、`desktop/lib/config.js:132` | 跨平台分支不完备 | ① 非 Windows 的 `killProcessTreeSync` 只 `process.kill(pid,'SIGKILL')`（`backend.js:61`），Linux 上无法杀进程组/子树；② `setAutostart` 依赖 `app.getLoginItemSettings/setLoginItemSettings`（`main.js:496-497`），Linux 无此能力，勾选后静默无效；③ `ffmpegPath` 硬编码 `tools/ffmpeg/bin/ffmpeg.exe`（`config.js:132`），Linux 下必然不存在（`diagnostics.ffmpegInfo` 会回退 PATH，但配置值本身失真）。`electron-builder.yml:94-113` 已提供 Linux target，故这些分支会真实被走。 | ① POSIX 用 `process.kill(-pid)`（需 `detached:true` 建进程组）或 `pkill -P`；② autostart 在 Linux 用 `~/.config/autostart/*.desktop` 或隐藏该选项；③ ffmpeg 路径按 `process.platform` 分支或改为"目录 + 可执行名"。 |
| P2 | `desktop/assets/installer.nsh:6-12` | `--clean-data` 直接整目录删除用户数据，无二次确认 | `RMDir /r "$APPDATA\CX-VoiceWorkStation"` 会删掉 `userData` 下全部内容：日志、`instance-id.txt`、`updates/backups`、以及打包态的数据根（`main.js:92`，含 `songs/voice_refs/projects/engines`）。卸载器为静默参数触发，无确认步骤。 | 改为按白名单删除（仅 `logs/`、`updates/`），或删除前弹确认并列出将被删除的目录；`engines/` 与 `songs/` 默认保留。 |
| P2 | `desktop/lib/backend.js:154-162`、`desktop/lib/backend.js:196-209`、`desktop/lib/backend.js:465-481` | 实例复用判定偏弱 + pid 复用风险 | `_isOurInstance()` 在老后端无 `instance_id` 时回退为"`instance.json` 记录 pid 存活 + 端口一致 + `/health` healthy"（`backend.js:158-161`）；`instance.json` 的 pid 是上次写入的，可能已被系统复用给无关进程。`stop()` 随后会对该 pid 执行 `process.kill` / `taskkill /T /F`（`backend.js:468-480`），存在误杀风险。 | 复用判定改为必须拿到 `instance_id` 匹配（后端已支持 `main.js:238` 传 `CXO_VWS_DESKTOP_INSTANCE_ID`，可要求其强制返回）；对 `instance.json` 增加 `createdAt` 与进程启动时间比对。 |
| P2 | `desktop/lib/backend.js:188-223` | 端口探测与 spawn 之间存在 TOCTOU | 先 `probeTcp(port)` 判定空闲（`backend.js:190-194`），再 `spawn` uvicorn 去 bind（`backend.js:223`），中间窗口期内本机任意进程可抢占端口；uvicorn bind 失败即退出，进入退避重启直到熔断（用户看到"服务无法启动"）。结合 P0 的白名单，被抢占的端口页面若被加载还会继承 preload 桥。 | 由后端自行 bind `:0` 并把实际端口回写（`--port 0` + 读取 `/health`），或 spawn 前用 `net.createServer().listen()` 占位并在 spawn 后立即释放；抢占检测到后重试下一个端口。 |

### P3

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P3 | `desktop/lib/logger.js:33-54`、`desktop/lib/logger.js:56-66` | 日志轮转含死分支，且每条日志同步 IO | `if (index + 1 > this.keepFiles)`（`logger.js:42`）在 `index ≤ keepFiles-1` 时恒为假，该分支不可达（`keepFiles` 实际保留 6 个文件）；`log()` 每次 `statSync` + `appendFileSync`（`logger.js:60-61`），后端 stdout 高频时主进程被大量同步写盘阻塞。 | 删除死分支并明确保留策略；改为写入流（`createWriteStream` + 定时检查大小），或批量 flush。 |
| P3 | `desktop/lib/diagnostics.js:14`、`desktop/lib/diagnostics.js:136-149` | 脱敏正则误伤与漏判 | `SECRET_KEY = /(pass(word)?|secret|token|api[_-]?key|credential|auth)/i` 会把 `author`、`autostart` 一类键也替换为 `***`（`diagnostics.js:142`）；同时只按 key 判断，值内嵌密钥不处理。 | 改用白名单 + 精确键名匹配（`/^(password|passwd|secret|token|api_?key|credential)$/i`），并对值做模式匹配。 |
| P3 | `desktop/preload.js:36-38`、`desktop/electron-builder.yml:52-71` | 更新闭环缺失、无代码签名 | preload 只暴露 `checkUpdate/downloadUpdate`（`preload.js:37-38`），`apply/rollback` 无任何 GUI 入口（与 `updater.js:20-24` 的注释一致）；`win` 段无 `signingHashAlgorithms`/证书配置，产物未签名（AGENTS.md §7.6 已登记为未实跑）。 | 补齐"退出后应用更新"的独立 updater 进程（`--apply-update` 模式）与回滚入口；补 Authenticode 签名流程（CI 侧）。 |
| P3 | `config.default.json:126` | 配置键无消费方 | `desktop.enabled` 在 `lib/config.js:80-135` 中从未被读取，属死配置。 | 删除该键或实现其语义（如"是否启用桌面壳"）。 |
| P3 | `desktop/lib/python.js:57-61` | 裸命令候选不做存在性预检 | 仅当 `exe` 含 `path.sep` 或以 `.exe` 结尾才 `existsSync`；`'python'`/`'python3'` 直接 `spawnSync`。Windows 的 Microsoft Store 别名可能拉起商店或挂到 20s 超时。 | 对系统候选先 `where`/`which` 解析，命中后再探测；或把超时降到 5s。 |
| P3 | `desktop/lib/backend.js:150-162` | `/health` 缺少 `instance_id` 时的语义依赖后端配合（文档已注明） | 注释自述"文档已注明后端补字段的后续项"（`backend.js:150-153`）。属已知技术债，非新问题。 | 后端确保 `/health` 恒返回 `instance_id`，随后删除回退分支。 |

---

## 三、亮点

1. **Electron 基线配置正确**：`contextIsolation: true` / `nodeIntegration: false` / `sandbox: true` / 无 `webSecurity: false` / 无 `remote` / `Menu.setApplicationMenu(null)`（`main.js:176-190`、`737`）。本地三页 `renderer/*.html` 均带严格 CSP `default-src 'none'; script-src 'self'`。
2. **窗口打开策略默认拒绝**：`setWindowOpenHandler` 恒返回 `{action:'deny'}`，仅对 localhost 走系统浏览器（`main.js:161-166`），没有"新窗口继承权限"的问题。
3. **更新器验签链路设计正确**：`canonicalJson` 稳定序列化 + Ed25519，`check()` 与 `apply()` 双路径都验签；通道隔离（stable 拒绝 beta 清单，`updater.js:307-309`）；签名不符**不伪装成"无更新"**（`updater.js:372-374`），这一点比多数自研更新器做得好。
4. **更新拒绝场景的实测覆盖扎实**：`test-updater.js` 用真实 HTTP 静态源 + 真 Ed25519 密钥对，覆盖错误公钥、无公钥、整包追加篡改、patch 篡改、descriptor 篡改、差分源版本不符共 10 组拒绝场景（`test-updater.js:291-627`），并校验"差分未请求整包"（`493`）与"回滚后 config/用户数据保留"（`389-393`）。
5. **tar 解包三重防护**：`normalizeArchivePath` 拒绝绝对路径/盘符/`..`（`updater.js:146-156`）、`path.resolve` 前缀二次校验（`updater.js:197-199`）、非普通文件类型直接抛错（拒绝 symlink/hardlink，`updater.js:185-187`）；blockmap 侧 `normalizeRelative`/`safeJoin` 同口径（`blockmap.js:42-61`）。
6. **进程状态机可测且 E2E 覆盖到位**：STARTING/READY/DEGRADED/DEAD + 指数退避 + 窗口内熔断 + `instance_id` 握手 + 端口自愈；E2E 覆盖了崩溃重启、熔断 DEAD、单实例、端口占用自愈、退出无残留 pid（`e2e/desktop.spec.ts:334-660`），并用 `findBackendRootPidsInRange` 断言"范围内只剩 1 个后端根进程"（`468`、`579`、`634`）——这是少见的强证据。
7. **首帧重试被纯函数化**：`planUiLoadRetry` 与 Electron 事件解耦，4 条分支全部有单测（`scripts/test-ui-load-retry.js`）；`did-finish-load` 明确排除 Chromium 错误页（`uiLoadFailurePending` + `#root` 双重判定，`main.js:235-247`），并有 E2E 用例 9 用 `webRequest.onBeforeRequest` 取消首次请求制造真实失败。
8. **"端口可导航即导航"的优化有边界**：`_pollNavigable` 与 `_pollReady` 并行但互不改变状态语义（`backend.js:305-338`），失败路径明确交给状态机与重试，没有为了"3 秒直达"而牺牲正确性。

---

## 四、未覆盖部分

1. **未实跑（不得视为 PASS）**：
   - 真实 NSIS/portable 打包态的"安装 → 检查更新 → 下载 → 退出后 apply → 回滚"全链路；
   - portable 模式下的 `appDir` 实际取值与更新有效性（P2 相关结论为静态推演）；
   - 断电/强杀中断 `apply()` 后的安装目录状态与下次启动行为；
   - 800MB 级真实更新包下 `gunzipSync` 的内存与耗时表现；
   - Windows Authenticode 代码签名（无证书，与 AGENTS.md §7.6 一致）；
   - Linux GUI 与 `AppImage`/`deb` 包内 tray/autostart 实行为（无 DISPLAY）。
2. **未逐行阅读**：`desktop/scripts/test-uninstall.ps1`、`desktop/scripts/validate-linux-package.sh`、`desktop/scripts/test-packaged-boot.ps1`、`desktop/scripts/measure-packaged-boot.ps1`、`desktop/renderer/theme.css`；`e2e/desktop.spec.ts` 仅抽样阅读关键断言（用例 1-10 的断言段落）。
3. **跨域依赖未验证**：后端（`workstation/`）是否会把 API Key / 访问凭据打印到 stdout——这决定 P2「日志敏感信息」的实际定级；前端（`frontend/`）是否存在可利用的 XSS/`dangerouslySetInnerHTML`——这决定 P0 的可利用性门槛。两项均属其他审查域。
4. **未验证**：`/health` 是否在全部失败路径下都返回 JSON（影响 `httpHealth` 的 `ok` 语义）；`window_seconds` 内重启计数 `restartTimes` 在 READY 后不清零是否会造成"长周期健康运行后仍被熔断"（`backend.js:412-424`，静态看 `restartTimes` 只在 `restart()` 与窗口过滤时清理，属可疑点，建议实测确认）。
