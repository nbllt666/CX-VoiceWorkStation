# 09 安全审查（全栈 · 可利用性导向）

- 审查日期：2026-11-28
- 范围：`workstation/`（FastAPI 后端）、`frontend/src`、`desktop/`（Electron）、`tools/`（安装器）
- 方法：危险模式检索（subprocess / 路径拼接 / 解包 / 反序列化 / 上传 / CORS / 前端 sink / 密钥）+ 逐个命中点回溯「入口 → 数据流 → 危险操作」
- 只读审查：本次未修改任何源码；本文件为唯一新增产物

---

## 一、威胁模型简述

服务自述「本机单用户、默认 127.0.0.1、不做鉴权」，因此**不能只按"本机无威胁"结案**，因为浏览器是天然的混淆代理（confused deputy）。本报告按三条攻击面分级：

| 攻击面 | 具体能力 | 结论 |
|---|---|---|
| A. 本机其他进程 / 其他 OS 用户 | 直接 `curl 127.0.0.1:8200`，无任何凭据 | 全部 API 均可达（无鉴权是既定设计，故仅把"可造成不可逆后果"的接口计为高危） |
| B. 用户浏览器里的任意页面 | 沙箱 iframe（`<iframe sandbox="allow-scripts">`）、本地 `file://` 页面、`srcdoc` 页面的 `Origin` 均为 **`null`** | **`null` 在 CORS 白名单内 ⇒ 跨站页面即为"已授权客户端"**（见 P0-1） |
| C. 局域网 / DNS 重绑定 | 默认只绑 `127.0.0.1`（`config.default.json` `server.host`、`desktop/lib/backend.js:229`），但**不校验 `Host` 头** | 重绑定后可发"简单请求"（multipart POST）做盲写；JSON/PUT/DELETE 因预检被 CORS 拦下（见 P2-1） |

关键前提（实测确认，非推测）：
- uvicorn 在路由前对 `raw_path` 做百分号解码，`{path_param}` 的正则允许 `\`。因此 **`%5C` 可把 Windows 反斜杠带进路径参数**，而 Starlette 只按 `/` 切分路由。
- `workstation/config.py:25-33` 的 `cors_origins` 默认含字符串 `"null"`，`config.default.json` 同样。Starlette 对命中白名单的 Origin 原样回写 `Access-Control-Allow-Origin: null`（且 `allow_credentials=False`，不影响读取响应体）。

---

## 二、漏洞清单

严重度定义：**P0** 可远程触发 + 不可逆/高危；**P1** 需特定前置但后果严重或可扩大攻击面；**P2** 需本机权限或利用链较长；**P3** 加固项/信息泄露。

| 严重度 | 位置 (file:line) | 攻击路径（谁能从哪一步触发） | 影响 | 修复建议 |
|---|---|---|---|---|
| **P0-1** | `workstation/config.py:25-33`（`"null"` 在 L31）、`config.default.json` 的 `server.cors_origins`、`workstation/main.py:95-101` | 攻击者在任意网站投放 `<iframe sandbox="allow-scripts" src="data:...">`（或诱导用户打开下载的 `.html`）→ 该页 `Origin: null` → 请求 `http://127.0.0.1:8200/...` 命中 CORS 白名单 → 预检通过、响应体可读。零点击即可枚举 `GET /api/audio-files/*`、`GET /api/music/drafts`、`GET /api/settings/status`，并 `POST` JSON（含 P0-2、P1-2） | 本地无鉴权 API 的全部读写能力被任意网页获取：读取用户全部歌曲/草稿/音色卡元数据、删除文件（P0-2）、触发引擎在线安装（P1-2，等价于远程安装 pip 包） | 删除 `"null"`；`file://` 场景改为 Electron 自定义协议或同端口托管（前端已由 `/ui` 托管，无需 `null`）。若必须支持本地文件页，用 `127.0.0.1` 下的独立页面而非 `null` 源，并对全部写操作加自定义头（如 `X-Requested-With`）+ 服务端强制校验（简单请求无法伪造） |
| **P0-2** | `workstation/music/draft_registry.py:1062-1064`（入口 `workstation/api/music.py:350-359`） | `DELETE /api/music/drafts/..%5C..%5C..%5CUsers%5C<user>%5CDocuments`。`delete_draft` 直接 `os.path.join(_drafts_dir_abs(), draft_id)` 后 `shutil.rmtree`，**无正则、无 resolve、无 is_root 校验**；且 `rmtree` 在 `existed=False` 时照常执行（`existed` 只控制事件发布，`workstation/music/draft_registry.py:1059-1072`）。同源 `GET/DELETE` 无需草稿已存在 | 以服务进程权限**递归删除任意目录**（Windows 实际路径已验证：`data\drafts\..\..\..\Windows\Temp\x` → `C:\Windows\Temp\x`）；不可恢复；响应 `{"success":bool}` 额外泄露目录存在性 | 与 `get_duet_task`/`project_dir` 对齐：`_ID_RE = ^[A-Za-z0-9_-]{1,64}$` 先行校验，再 `Path(root, draft_id).resolve()` + `is_relative_to(root)`；不合法直接返回 `success:false`/404，不得进入 rmtree。建议同时给 `_draft_file_path`（L301）加同一校验 |
| **P1-1** | `workstation/services/duet_pipeline.py:126-130`（入口 `workstation/api/duet.py:29-93`；另一入口 `workstation/protocols/tool_registry.py:1219-1244` 的 `cover/duet_submit`，经 `POST /call`） | `audio_path` 仅做 `Path(audio_path).is_file()`，**未限定在 `data/` 内**（同模块 `cover.py:97-117` 有白名单，duet 没有）。传入 `C:\Users\<user>\Music\私录音频.wav`、`C:\Windows\Media\*.wav` 等 → demucs 分离 → 产物落到 `data/duet/<task_id>/`（`duet_pipeline.py:243-247`）→ 经 `GET /api/audio-files/duet/<task_id>/vocals.wav` 取回。非法路径返回 `音频文件不存在` 与受理 202 构成**任意路径存在性探测** | 任意本地音频文件泄露（含其他用户/其他程序数据）；路径存在性 oracle；配合 P3-1 泄露的绝对路径可精准定位 | 复用 `cover._validate_input_path`（`data/input` 白名单）或 `duet_pipeline._AUDIO_ALLOWED_ROOT` + `is_relative_to` 强校验；`/call` 的 `duet_submit` 分支必须走同一校验函数，不得各自实现 |
| **P1-2** | `workstation/api/svc.py:131-154` → `workstation/services/svc/install_manager.py:162-206` → `tools/install_svc_engine.py`（在线分支） | `POST /api/svc/engines/seedvc/install`（body 可为 `{}`）。`_ensure_installable` 仅校验引擎 id，随后 `create_subprocess_exec(sys.executable, install_svc_engine.py, --engine, seedvc)` → `git fetch` + `python -m venv` + `pip install`（`tools/svc_engines/base.py`、`install_svc_engine.py:202-265`）。配合 P0-1，网页可直接触发 | 无鉴权地在本机**联网拉取并安装第三方代码/权重**（供应链入口）；可被滥用为磁盘/带宽消耗，或在上游仓库被投毒时直接获得代码执行 | 在线安装加"人类显式确认"闸门（如请求体必须含一次性 token，由桌面壳/CLI 下发）；至少对 `device`/`mirror` 做枚举校验（现由 CLI argparse 兜底，但 API 层无约束）；结合 P0-1 修复后风险显著下降 |
| **P2-1** | `workstation/main.py:82-101`（无 `Host`/`Origin` 强校验中间件） | DNS 重绑定：页面源 `http://evil.com` 重绑定到 `127.0.0.1` → `multipart/form-data` POST（`/api/audio-uploads`、`/api/projects/{id}/assets`、`/api/voice-refs`）属"简单请求"，**不触发预检即被执行**；读取响应被 CORS 拦住，形成盲写/盲上传 | 盲写磁盘（写满配额）、污染工程/音色库；无法直接读回数据 | 增加 `TrustedHostMiddleware(allowed_hosts=["127.0.0.1","localhost"])`；写接口校验 `Origin` 存在时必须在白名单（Origin 缺失=非浏览器，可放行） |
| **P2-2** | `workstation/mcp/http_router.py:194-220`、`workstation/api/cxfc_plugin.py:74-82` → `workstation/protocols/tool_registry.py:1478-1497` | `POST /mcp` 仅 `initialize` 即下发 `Mcp-Session-Id`，无任何凭据；`POST /call` 全量分发 18 个工具（含 `svc/infer`、`music_upload_audio`、`music_delete_draft`、`project_edit`）。本机任意进程 / 其他 OS 用户直接可用 | 本机多用户场景下等价于"人人都是管理员"；与 P0-1 组合后 Web 侧同样可控 | 若维持无鉴权设计，至少在文档与启动日志中显式声明；建议给 `/mcp`、`/call` 加本机 token（首次启动生成并写入 `config.json`，仅桌面壳/CLI 可读） |
| **P2-3** | `workstation/music/draft_registry.py:301-302`（`_draft_file_path`）、`1015-1031`、`1116-1135` | `GET /api/music/drafts/..%5C..%5C<dir>` → 读 `<dir>/draft.json` 并尝试按草稿解析。仅当目标文件是合法草稿 JSON 时才回显内容（否则 KeyError→500），且 `execute_command` 因注册表未命中不会写入 | 受限的任意 `draft.json` 读取/存在性探测；异常栈信息泄露（debug 配置为 `true`） | 同 P0-2 的正则 + `is_relative_to`；`load_draft` 包一层异常收敛，避免 KeyError 冒泡 |
| **P2-4** | `tools/install_svc_engine.py:353-363`（`_read_deletions`）、`480-484`（`obsolete.unlink()`）、`442-455`（`shutil.copy2`） | 差分包 `deletions.json` 的 `paths[]` 只校验"是字符串数组"（`tools/verify_enginepack.py:354-359` 仅校验哈希），随后 `target / engine_rel` 直接 `unlink()`；`..\..\x` 可越出 `engines/<id>/`。同理 `lock.files[].path`（`_payload_entries`）未归一化 | 以安装器权限**删除目标目录之外的任意文件**（`ignore_errors` 外的真实 unlink）；仅在"本地执行 `install_svc_engine.py --offline --diff` + 攻击者可控包（已签名或 `--allow-unsigned`）"时可达 | `_read_deletions` 与 lock 路径统一 `PurePosixPath` 归一 + 拒绝绝对路径/`..`/盘符（照抄 `voice_refs/store.py:489-502` 的实现）；越界即整包拒绝 |
| **P3-1** | `workstation/api/protocol_status.py:145-176`、`workstation/api/cover.py:76-94` | 未鉴权 GET 返回 `models_dir`/`training_data_dir`/`diffsinger_dir`/`ffmpeg_path`/`voice_profiles_dir` 等**绝对路径**及存在性 | 本机用户目录结构、安装布局泄露；为 P1-1 的路径探测提供现成目标 | 只返回 `exists` 布尔与脱敏后的相对路径；绝对路径仅日志可见 |
| **P3-2** | `desktop/main.js:159-174` | `will-navigate` 放行**任意 `file://`**；渲染进程若被引导跳转到本地 HTML，该页会继承 `preload.js` 注入的 `window.bootstrap`（`desktop/preload.js:16-50`：`restartBackend`/`quit`/`installEngine`/`exportDiagnostics`） | 需先有本地 HTML 落地并被导航（利用链长）；成功后可用特权 IPC | 收窄为精确的 `file://` 白名单（setup/日志页固定路径），其余 `preventDefault` |
| **P3-3** | `workstation/services/sovits_svc_infer.py:96-116` + `workstation/services/svc/sovits.py:141-155` | `model_path` 白名单含 `so_vits_svc_dir/logs`；若该目录可被写入任意 `.pth`，第三方 `inference_main.py`（上游 `torch.load`）反序列化即为 RCE | **待验证**：当前没有从 HTTP 写入 `engines/**` 的路径（上传固定落 `data/input` 且重命名 uuid），故暂未构成可用链 | 白名单收窄到 `models_dir`（只读 ModelStation 目录）；上游加载加 `torch.load(weights_only=True)`（属引擎侧，需上游改动） |
| **P3-4** | `workstation/api/audio_uploads.py:32-52`、`workstation/api/projects.py:49,257-266`、`workstation/api/voice_refs.py:31,107-116` | 上传仅校验扩展名，不校验魔数/容器结构（`.wav` 可为任意字节，如 HTML/SVG） | **已被缓解**：`audio_files.py:177-195` 只按扩展名选 `media_type` 且 `FileResponse(filename=...)` 强制 `Content-Disposition: attachment`；`voice_refs.py:199-212` 同理。无存储型 XSS | 建议补 `soundfile`/`ffprobe` 头部探测（现有 `_probe_audio` 已是雏形），并对 `.wav` 做最小头部校验 |

统计：**P0 = 2，P1 = 2，P2 = 4，P3 = 4**（P3-3 标"待验证"）。

---

## 三、已确认不可利用的疑似点（避免重复排查）

以下位置**有危险模式但防护到位**，逐一给出证据，后续不必再查：

| 疑似点 | 结论 | 证据 |
|---|---|---|
| `GET /api/audio-files/{category}/{filename:path}` 路径穿越 | 不可利用 | `audio_files.py:45-57` 与 `181-195` 双处 `resolve()` + `is_relative_to(base)`；category 走白名单 `_category_dirs()`（`125-142`）；扩展名表外直接 404 |
| 上传落盘覆盖 / 穿越 | 不可利用 | `audio_uploads.py:63-70` 服务端 uuid 重命名 + `dest.resolve().is_relative_to(input_dir)`；`.part` 临时文件 + `replace`；`projects.py:275-288` 同构（`asset_<uuid>`）；`voice_refs.py:126,167` 临时名亦为 uuid |
| `voice_refs` 导入包 zip 解包（Zip-Slip / 炸弹） | 不可利用 | `services/voice_refs/store.py:477-512` 逐条拒绝绝对路径、盘符、`..`，再 `resolve()`+`is_relative_to`，并有条目数/解压总量上限 |
| `enginepack` tar 解包 | 不可利用 | `tools/build_enginepack.py:226-244` 使用 `tarfile.extractall(filter="data")`（Python 3.12 过滤器，拒绝越界/绝对路径/设备文件） |
| `DELETE /api/music/songs/{song_id}` | 不可利用 | `api/music.py:203-228`：`_SONG_ID_PATTERN`（`services/song_pipeline.py:70`）+ `resolve()`+`is_relative_to` 双保险 |
| 工程 id / 素材 path / 混音路径 | 不可利用 | `projects/store.py:101-113`、`144-153`、`156-201`（`..`、绝对路径、盘符全拒）；`audio/timeline_mixer.py:51-62` 二次防护 |
| `sovits_svc` 推理 `audio_path` / `model_path` / `reference_audio_path` | 不可利用 | `services/sovits_svc_infer.py:81-116` 白名单（默认 `data/input`）；`svc/sovits.py:154` 透传；零样本引擎各自校验 `seedvc.py:364-388`、`yingmusic.py:423-490` |
| `/api/cover/analyze` 的 `audio_path` | 不可利用 | `api/cover.py:97-117` 白名单 `data/input`（**注：duet 缺同款校验，见 P1-1**） |
| A/B 试听 `audio_path` | 不可利用 | `services/voice_refs/abtest.py:43-64` 三根白名单 |
| `ship` 上传音频创建音色卡（任意路径） | 当前不可达 | `services/voice_refs/store.py:329-352` 的 `create_card` 确实不校验 `source_path`，但唯一调用方 `protocols/tool_registry.py:1574` 未注册进 `_TOOL_HANDLERS`（`1478-1497`），HTTP 无法触达。**若未来把它接入 `/call` 或 MCP，此点立即变成任意本地文件读取** |
| `eval` / `exec` / `pickle` / `yaml.load` / `torch.load` | 源码零命中 | 全 `workstation/` 检索无命中；`json.load` 为唯一反序列化（`config.py:298-304`、`draft_registry.py:1131`、`projects/store.py:230`），不含代码执行 |
| `subprocess` / `shell=True` | 无 shell 注入 | 全部为 `asyncio.create_subprocess_exec` 或 `subprocess.run([...])` 列表传参（`sovits_svc_infer.py:229`、`vocal_separator.py:167`、`projects.py:195`、`exports.py:141`、`install_manager.py:51`）；`shell=True` 零命中；有超时与 terminate→kill 兜底 |
| 前端 XSS | 不可利用 | `frontend/src` 内 `dangerouslySetInnerHTML`/`eval`/`new Function` 零命中；`StaffScore.tsx:426,648` 的 `innerHTML` 仅赋 `''`（清空 VexFlow 容器）；`lib/broadcast.ts:26-35` 用 `BroadcastChannel`（同源），非 `postMessage` 监听 |
| 前端 localStorage 敏感数据 | 不可利用 | 仅存 UI 偏好与 id：`layoutStorage.ts:41,70`、`lastDraft.ts:11,20`、`StaffScore.tsx:62,181`、`auditionStore.ts:34,48`；无 token/路径/密钥 |
| Electron 隔离 | 已加固 | `desktop/main.js:181-187`：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；`preload.js` 仅经 `contextBridge` 暴露窄接口；`ipcMain` 处理器均对入参做映射/白名单（`main.js:559-586`、`605-620`） |
| 更新包校验 | 已加固且 fail-closed | `desktop/lib/updater.js:77-96`（缺 `signature`/`publicKeyPem` 直接失败）、`310-315`、`443-453`（整包 sha256）、`495-508`（差分 patch/descriptor 双哈希）；`config.py:209-213` 的 `updater.public_key` 默认为空 ⇒ 校验必失败而非跳过 |
| 密钥落盘 / 日志 | 未发现泄露 | `config.json` 实测仅 `svc/music/audio_upload/separation/projects/voice_library/cover_analysis/sovits_svc` 段，**无 api key/token**；`.gitignore` 忽略 `/config.json`、`.env*`；`git ls-files` 未跟踪；`desktop/lib/diagnostics.js:14` 对 `pass|secret|token|api_key|credential|auth` 做导出脱敏 |
| 绑定地址 | 默认回环 | `config.default.json` `server.host=127.0.0.1`、`main.py:187`、`desktop/lib/backend.js:229` 显式 `--host 127.0.0.1`；仅 Docker 内 `0.0.0.0`（README:210 已声明由使用者控制暴露） |

---

## 四、安全基线建议（可执行）

1. **收口 CORS 的 `null` 源，并给写操作加"简单请求不可伪造"的头校验**：删除 `config.py:31` 与 `config.default.json` 中的 `"null"`；对所有非 `GET` 路由校验 `Origin`（若存在）∈ 白名单 **且** 必带自定义头 `X-VWS-Client`（`main.py` 加一个 `BaseHTTPMiddleware`，10 行内）。仅此一条即可切断 P0-1/P1-2/P2-1 的"网页可达"前提，同时保持桌面壳与前端无需改动（同源 `/ui` 请求自然带自定义头）。
2. **把所有"路径参数"统一到一个校验函数并强制使用**：在 `workstation/services/security_utils.py` 新增 `safe_join(root, name, *, pattern=r"^[A-Za-z0-9_-]{1,64}$") -> Path`（`resolve` + `is_relative_to` + 正则 + 拒绝 `\`/`/`/`..`/盘符），并把 `draft_registry.delete_draft`(`1062`)、`_draft_file_path`(`301`)、duet `audio_path`(`duet_pipeline.py:126`) 改为调用它。禁止任何模块再直接 `os.path.join(root, 用户输入)`。
3. **上传与外部输入补"内容级"校验**：所有音频上传（`audio_uploads.py`、`projects.py`、`voice_refs.py`）在写盘后调用现有 `_probe_audio`（`projects.py:152`）/`sf.info` 做头部探测，失败即删除并 400；`data/input` 落盘目录禁止被 `audio-files` 任一 category 指向（当前已满足，作为回归约束写进测试）。
4. **把"无鉴权"变成"有本机凭据"**：首次启动生成 32 字节随机 token 写入 `config.json`（文件权限 600），桌面壳/CLI 注入 `Authorization: Bearer`，服务端中间件校验；`/mcp`、`/call`、`/api/svc/*` 必须校验。同时加 `TrustedHostMiddleware(allowed_hosts=["127.0.0.1","localhost"])` 阻断 DNS 重绑定。
5. **安装/更新链路的"包内路径"与"人类确认"双闸门**：`tools/install_svc_engine.py` 的 `_read_deletions`/`_payload_entries` 统一走 `PurePosixPath` 归一 + 越界拒绝（照抄 `voice_refs/store.py:489-502`）；在线安装 API 增加一次性确认 token（由桌面向导或 CLI `--yes` 下发），避免纯 HTTP 可触发联网装包。

---

## 五、复核用最小命令（可选）

```
# P0-2 复现（务必在临时目录先造一个 victim 目录，不要对真实目录执行）
mkdir C:\Temp\victim_test
curl -X DELETE "http://127.0.0.1:8200/api/music/drafts/..%5C..%5C..%5CTemp%5Cvictim_test"
# 预期（修复前）：victim_test 被递归删除；修复后：{"success": false}
```

> 说明：以上复现仅用于验证修复效果。修复前**不要**对任何真实目录执行。
