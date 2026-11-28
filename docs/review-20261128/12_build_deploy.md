# 12 构建 / 部署 / 离线交付 / 供应链完整性审查

- 审查日期：2026-11-28
- 审查域：Dockerfile、.dockerignore、`deploy/`（compose + systemd + Windows 服务）、启动脚本（`start*.bat` / `install-offline.bat`）、依赖声明（`pyproject.toml` / `requirements.txt` / `frontend/package.json` / `desktop/package.json`）、`tools/` 全部 11 个脚本、`checksums.sha256` / `MANIFEST.sha256` / `vendor/`
- 方法：全量读取上述文本文件 + 实测统计（清单条目按前缀聚合、wheelhouse 与 freeze 版本比对、vendor 各子树文件计数、build-info/npm-cache-manifest 交叉核对）+ 与 `AGENTS.md` §7.6「未实跑项口径」对齐
- 只读审查：未修改任何源码与脚本；本文件为唯一新增产物
- 实跑环境限制：本机无 Docker、无 systemd、无 NSSM、无 minisign；`install-offline.bat` 会改写 `.venv`/`node_modules`（破坏性），均未实跑，相关结论以静态证据为准并逐条标注

---

## 一、结论摘要

1. **供应链完整性闭环存在一个结构性缺口（P0）**：`MANIFEST.sha256`（18480 条）与 `checksums.sha256`（92 条）的覆盖范围是 `vendor/ + frontend/dist/ + 少数脚本`，**对 `workstation/`（后端源码）、`contracts/`（冻结契约）、`deploy/`、`desktop/` 的条目数均为 0**（实测按路径前缀聚合：`vendor 18462 / frontend 9 / tools 4 / 其余各 1`）。唯一能比对后端源码的 `tools/verify_migration.py` 又依赖本机外部源目录 `C:\CX-O\...`（`verify_migration.py:16-17`），并且把 46 个后端文件列入 `MODIFIED_ALLOWLIST` 永久豁免（`:53-103`，含 `main.py`/`config.py`/`tool_registry.py`/`draft_registry.py`）。结论：**交付包内改动任意后端逻辑，`verify_offline.py` 仍会 PASS=8 WARN=1 FAIL=0**。
2. **离线 Python 依赖的校验是"名字级"而非"内容级"（P0）**：`verify_offline.py:192-220` 只比对 wheel 的**分发名**是否覆盖 `requirements.txt` 的名字，不比对版本、不比对哈希；`install-offline.bat:81` 先 `pip install`，`:111` 才跑校验。旁证：`vendor/wheelhouse-manifest.txt` 与 `wheelhouse/` 实际文件已不一致（`python_multipart 0.0.32` vs `python-multipart-0.0.33-*.whl`、`platformdirs 4.14.0` vs `platformdirs-4.14.2-*.whl`；且 wheelhouse 有 76 个 wheel，freeze 只有 67 行，`cryptography/pyjwt/pywin32/sse_starlette/truststore/httpx2/httpcore2/mcp_types` 未出现在 freeze 中）。同名替换的恶意 wheel 会被直接装进运行时且事后不可发现。
3. **依赖声明三处不一致 + 四套 Python 版本口径并存（P1）**：`pyproject.toml:5-12` 只声明 4 个依赖（`requires-python >=3.10`），`requirements.txt:2-19` 声明 15 个（且同名依赖下限更高：`anyio>=4.0` vs `>=3.7`、`jsonschema>=4.20` vs `>=4.0`、`librosa>=0.10` vs `>=0.11`）；`requirements.txt` 完全缺少 `fastapi/uvicorn/pydantic/soundfile/numpy/python-multipart/referencing/httpx/mcp` 在 pyproject 中的对应声明。运行时版本口径实际有四个：声明下限 3.10、Docker 镜像 3.11（`Dockerfile:30`）、离线 wheelhouse 与桌面壳硬要求 3.13（`install-offline.bat:45`、`desktop/lib/python.js:85`）、生成 build-info 的本机解释器 3.14.4（`frontend/build-info.json:23`）。
4. **服务态三条路径的安全口径互不一致（P1）**：systemd 绑定 `127.0.0.1`（`deploy/systemd/cx-voiceworkstation.service:51`），compose 却把 8200 发布到宿主机所有网卡（`deploy/compose.yml:23-24`），而服务本身无鉴权；Windows 服务以 `nssm install` 默认账户（LocalSystem）运行且安装失败无回滚（`deploy/windows/install-service.ps1:196-217`）；Docker 镜像无 `USER`，以 root 写入宿主挂载的 `../data`（`Dockerfile:30,77` + `compose.yml:32`）。
5. **亮点确实存在且质量不低**：enginepack 的「INDEX 哈希 → minisign 验签（默认 fail-closed）→ lock schema → 逐文件哈希 → 未登记文件检测 → `tarfile filter="data"` 防穿越」是一条完整链路（`verify_enginepack.py:203-378`、`build_enginepack.py:226-244`）；离线引擎安装做到了 staging + 原子 rename + 失败回滚 + 绝不写 `engine.json`（`install_svc_engine.py:191-200,336-345,502-511`）；在线引擎安装强制 40 位 commit pin 并回验实际 HEAD（`tools/svc_engines/base.py:194-235`）。缺的不是工程质量，而是**把同样强度的闭环套到"主程序本体"上**。

统计：**P0 = 4，P1 = 9，P2 = 21，P3 = 12（共 46 条）**（P0/P1 明细见下节首列；其中 P0-3/P0-4 属"离线介质与安装"维度）

---

## 二、问题清单

严重度沿用本项目既有口径（见 `docs/review-20261128/09_security.md`）：**P0** 交付物完整性/供应链可直接被绕过的阻断项；**P1** 特定条件下必然出错的部署/构建缺陷或明显安全降级；**P2** 加固与可复现性缺口；**P3** 整洁度与建议项。

### 2.1 清单与可复现性（维度 2）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P0-1** | `tools/build_offline_manifest.py:38-51`、`:54-65` | 两份清单的覆盖范围不含后端源码与契约，改一个后端文件不会被任何自检发现 | `MANIFEST_TREES = ["vendor","frontend/dist"]`、`MANIFEST_FILES` 共 11 项，无一为 `workstation/`、`contracts/`、`deploy/`；实测 `MANIFEST.sha256` 前缀分布：`vendor 18462 / frontend 9 / tools 4 / config.default.json, pyproject.toml, requirements.txt, start.bat, install-offline.bat 各 1`，`workstation|contracts|deploy|desktop` = **0 条**；`checksums.sha256` 92 条 = `frontend/dist` 9 + `vendor/wheelhouse` 76 + 7 个脚本 | 新增 `MANIFEST_TREES += ["workstation","contracts","deploy","tools","desktop/lib"…]`（或独立的 `SOURCE.sha256`），并在 `verify_offline.py` 增加一项硬校验；`dist/enginepacks`、`data/`、`engines/` 仍排除 |
| **P0-2** | `tools/verify_migration.py:16-17`、`:53-103` | 唯一能比对后端源码的工具依赖本机外部源目录，且 46 个后端文件被永久豁免，等价于"后端不可验" | `DEFAULT_SOURCE = Path(r"C:\CX-O\CX-O-VoiceWorkStation")`；豁免集含 `workstation/main.py`、`workstation/config.py`、`workstation/protocols/tool_registry.py`、`workstation/music/draft_registry.py`、`workstation/music/score.py` 等核心文件；离开开发机该脚本直接 `exit 2` | 把迁移基线固化为仓内 `baseline/SOURCE.sha256`（一次性生成、只追加），`verify_migration` 只读该文件；`MODIFIED_ALLOWLIST` 改为"带变更单号 + 哈希"的结构，禁止纯路径豁免 |
| **P2-1** | `tools/verify_offline.py:108-137` | 清单校验是**单向**的：只查"清单里的文件是否一致"，不查"磁盘上是否多了清单外的文件" | 循环只遍历清单行；无 `walk` 反查（对比同文件 `:161-176` 的 dist↔build-info 校验就有 missing/extra 双向） | 增加反向集合差（`set(磁盘) - set(清单)`）对关键子树报 WARN/FAIL；`vendor/` 可只报 WARN |
| **P2-2** | `vendor/engine-cache/`（无对应脚本引用）、`tools/build_offline_manifest.py:38` | 1.69 GB / 260 个文件的引擎物料目录既未文档化，也不在清单中 | `MANIFEST.sha256` 中 `vendor/engine-cache/` 条目数 = **0**；该目录最后写入时间 19:54–21:19，而 `MANIFEST.sha256` 生成于 19:32:42（晚于清单生成）；`vendor/README.md` 的物料表未登记该目录 | 要么纳入 `MANIFEST`（并补 `vendor/README.md` 行），要么整体移出 `vendor/`（放到 `engines-cache/` 并加 `.gitignore`），避免"最大体积最不可验" |
| **P2-3** | `frontend` 工具链 + `tools/build_offline_manifest.py:117-119` | dist 与 build-info 互相印证，但"源码 → dist"这一段无人校验：源码改了不重建、再重跑清单，全部 PASS | `build-info.json` 的 `dist_files` 由 `dist_snapshot()` 现算（`:238-241`），`verify_offline.py:140-189` 只校验 dist↔build-info 一致；`check_reproducible_build.py:30-39` 只做"两轮构建互相一致"，不比对已入仓 dist | `check_reproducible_build.py` 增加 `--compare-committed`：构建一次后与入仓 `frontend/dist` 逐文件比对，不一致即 FAIL |
| **P2-4** | `tools/check_reproducible_build.py:84-110` | 可复现检查只在同一 `node_modules` 上连跑两次构建，未固定环境变量、未覆盖 Python 侧产物 | 无 `SOURCE_DATE_EPOCH`/`TZ`/`LANG` 固定；`run_build` 直接 `npm run build`；脚本只覆盖 `frontend/dist`（`:25-27`） | 加环境固定；把 wheelhouse 的 `pip download` 与 enginepack 构建也纳入"两次构建哈希一致"检查，否则"可复现"只覆盖 30 个前端文件 |
| **P2-5** | `.gitignore:41` vs `MANIFEST.sha256`（17507 条 `vendor/python-3.13/*`） | 清单与版本库口径矛盾：可移植运行时被 gitignore，却被清单强制要求存在 | `.gitignore:41` 忽略 `vendor/python-3.13/`；清单内该前缀 17507 条 | 明确"MANIFEST 校验的是交付介质快照，不是仓库快照"，在 `verify_offline` 对该前缀缺失降级为 WARN，或把运行时改为介质内 `runtime/` 目录并单独一份清单 |
| **P2-6** | `tools/build_enginepack.py:236`、`:243` | `tarfile.extractall(filter="data")` 需 Python ≥ 3.11.4，与声明的 `requires-python >=3.10` 矛盾 | `pyproject.toml:5`；`filter=` 关键字在 3.10 上直接 `TypeError`，enginepack 构建/校验/安装三条路径全部不可用 | 改为 `if sys.version_info >= (3,11,4)` 分支，3.10 走手写成员校验；或把 `requires-python` 提到 `>=3.11` |
| **P2-7** | `frontend/build-info.json:23` | 构建元数据记录的解释器与交付解释器不同，且无告警 | `"python": "3.14.4"`，而 wheelhouse 为 cp313、Docker 为 3.11 | `build_offline_manifest.py` 在写 build-info 时若 `sys.version_info[:2] != (3,13)` 打印 WARN；`verify_offline` 校验该字段 |
| **P3-1** | `tools/build_offline_manifest.py:54-65` | `checksums.sha256`（92 条）与 `MANIFEST.sha256`（18480 条）语义重叠，两份清单的"权威性"未定义 | 两份都含 `start.bat`/`requirements.txt`/`tools/*.py` 等 7 个同名条目，但 dist 与 wheelhouse 只出现在前者 | 明确单一真相源：`MANIFEST` 面向介质完整性、`checksums` 面向交付验收；在 `vendor/README.md` 写清各自用途，或合并为一份并加 `--scope` 参数 |

### 2.2 依赖声明一致性（维度 1）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1-1** | `pyproject.toml:5-12`、`requirements.txt:2-19` | 双清单不一致，且 Docker 用 requirements、`pip install .` 用 pyproject，两条路径装出的依赖不同 | pyproject 4 项 vs requirements 15 项；同名下限冲突 `anyio>=3.7`/`>=4.0`、`jsonschema>=4.0`/`>=4.20`、`music21>=9.1`/`>=9.0`、`librosa>=0.11`/`>=0.10`；`workstation/` 实测 import 的 `fastapi/uvicorn/pydantic/soundfile/numpy/httpx/mcp/referencing` 在 pyproject 中全部缺声明 | 以 `requirements.txt` 为运行时真相源，`pyproject.dependencies` 指向同一份（`dynamic = ["dependencies"]` + setuptools 读 `requirements.txt`），或反过来用 `pip-tools`/`uv` 生成 `requirements.lock`；两处下限取较严者 |
| **P1-2** | `Dockerfile:30`、`:53` | 基础镜像用可变 tag、Python 依赖未锁版本 → 同一 commit 两次构建结果不同 | `FROM python:3.11-slim`（无 digest）；`pip install -r requirements.txt` 而 requirements 全为 `>=` 下限 | 改为 `python:3.11-slim@sha256:<digest>`；镜像内改用锁定的 `requirements.lock`（`--require-hashes`） |
| **P2-8** | `requirements.txt:17-19` | 生产依赖清单混入测试依赖，镜像与离线介质都携带 pytest | `pytest>=8.0`、`pytest-asyncio>=0.23`；`Dockerfile:27-28` 注释已承认"含测试依赖"；wheelhouse 也含 `pytest-9.2.0`/`pytest_asyncio-1.4.1` | 拆 `requirements.txt` / `requirements-dev.txt`；镜像与离线包只装前者 |
| **P2-9** | `tools/build_enginepack.py:122-139` | `zstandard` 被动态 import 但未在任何清单声明，打包格式在机器间不确定 | `import zstandard` 于 `:125`，失败即回退 `shutil.which("zstd")`（`:132-139`），再失败回退 `tar.gz`（`:216`） | 在 requirements 增加 `zstandard>=0.22`（或明确写"可选"并把 `--tar` 作为默认），并在 `vendor/README.md` 声明介质格式 |
| **P3-2** | `frontend/package.json:18-54` | 前端 dependencies/devDependencies 归类正确，无运行时包误放 | `react/react-dom/zustand/dockview/vexflow/tone/wavesurfer.js/lucide-react/@tanstack/react-query/@vexflow-fonts/bravura` 全在 `dependencies`；`src` 内除测试文件外未 import 任何 devDependency；`tailwindcss/postcss/typescript/vite/vitest/@testing-library/*` 均在 dev（构建期正确） | 无需修改；建议补 `"engines": {"node": ">=20"}` 与 `packageManager` 字段，锁定 npm 11 与 node 24 的漂移 |
| **P3-3** | `desktop/package.json:22-27` | 桌面壳只有 devDependencies，运行时依赖全为 Node 内建（正确），但无 `dependencies` 段导致 electron-builder 的依赖裁剪无显式依据 | `desktop/` 全量 `require()` 实测仅 `electron` + `child_process/fs/http/net/os/path/stream/zlib/crypto/events/assert` 等内建；`electron ^33.0.0` 在 dev（Electron 应用的规范做法） | 保持现状；在 `desktop/README.md` 记一条"禁止引入运行时 npm 依赖"的约束，避免未来误加 |

### 2.3 离线包与安装（维度 3）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P0-3** | `tools/verify_offline.py:192-220`（`wheel_dist_name` 见 `:83-91`） | wheelhouse 覆盖校验只看分发名，不看版本、不看哈希 | `uncovered = [name for name in required if name not in available]`；`available` 由文件名解析出的名字集合构成；`parse_requirements`（`:94-105`）直接丢弃版本约束 | 用 `importlib.metadata` 读 wheel 的 `METADATA` 校验 `Name+Version` 满足 PEP 440 约束；并把 `vendor/wheelhouse-manifest.txt` 升级为 `name==version --hash=sha256:...`，`verify_offline` 逐条比对 |
| **P0-4** | `install-offline.bat:81`、`:111` | 先安装后校验，且校验不含轮子哈希 → 介质被替换时恶意代码已进入运行时 | `:81` `pip install --no-index --find-links ...`；校验在 `:111` 也就是"装完才跑" | 安装前先跑一次"介质自检"（新加 `verify_offline --materials-only`），通过后再 `pip install --require-hashes` |
| **P1-3** | `install-offline.bat:45` 对比 `:64-68` | 版本闸门校验的是 `%PYEXE%`，但实际使用的可能是已存在的 `.venv`（可能不是 3.13） | `:45` 只检查 `%PYEXE%` 的 `sys.version_info[:2] == (3,13)`；`:64-68` 若 `.venv\Scripts\python.exe` 存在则直接 `set PYRUN` 并跳过创建 | 在 `:install_python` 开头对 `%PYRUN%` 再跑一次同样的版本断言；不满足时提示删除 `.venv` 重来 |
| **P1-4** | `install-offline.bat:21-41`、`pyproject.toml:5` | 离线安装硬绑 CPython 3.13，与声明的 `>=3.10` 不符；本机（3.14）无法安装 | `:41` "请安装 CPython 3.13"；`:45-50` 非 3.13 直接 fail；旁证 `frontend/build-info.json:23` 本机解释器为 3.14.4 | 要么把 `requires-python` 收到 `>=3.13,<3.14` 并在 README 写清，要么在 `vendor/wheelhouse` 同时提供 cp311/cp314 轮子（按 `sys.version_info` 选目录） |
| **P2-10** | `install-offline.bat:100-105` | `npm ci` 会先删 `node_modules`，离线缓存不完整时环境被破坏且无回滚 | `:100` 单条 `npm ci --offline`；失败仅 `goto :fail`（`:101-105`） | 先 `npm ci --dry-run --offline`（或 `npm cache verify`）预检，再执行真实安装；失败时保留原 `node_modules`（先 `robocopy` 备份） |
| **P2-11** | `install-offline.bat:56` | "依赖已预装"的判定只探测 5 个模块，遗漏 `mcp`/`pydantic`/`jsonschema`/`referencing`/`python-multipart` | `-c "import fastapi, uvicorn, music21, librosa, soundfile"` | 改为 `import` 覆盖全部 15 项（或用 `importlib.metadata` 比对 `wheelhouse-manifest.txt` 的 67 条） |
| **P2-12** | `tools/verify_offline.py:438-444`、`:543-546` | 该校验**不验证"安装可用性"**，只验证材料哈希；`--no-smoke` 时零运行时证据，而 `AGENTS.md` §十记录的正是 `--no-smoke` 结果 | 冒烟需后端已在跑，连不上即 `SKIP`；无 `import workstation.main` / 无 `pytest` 子集 | 增加硬校验"冷导入"：`subprocess.run([PYRUN,"-c","import workstation.main"])` 与 `uvicorn --help` 退出码；再加 `pytest tests/test_contract_alignment.py -q` 作为最小可用性证据 |
| **P2-13** | `install-offline.bat:118`（结束语） | 安装结束后只提示 "启动后端：start.bat"，未校验 8200 是否被占用、未校验 `data/` 可写 | 脚本全篇无 `netstat`/`Get-NetTCPConnection`/写权限探测 | 安装末尾追加 `/health` 端口探测与 `data/` 写测试，占用时提示可用端口（`desktop.port_range` 已声明 8200–8210） |

### 2.4 服务态（维度 4）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1-5** | `deploy/windows/install-service.ps1:196-217` | 安装失败无回滚：`nssm install` 已注册 `SERVICE_AUTO_START`，健康检查超时只 `exit 5`，留下半成品服务随开机自启 | `:196` 注册 → `:200` `Start SERVICE_AUTO_START` → `:215-216` `Start-Service` + `Wait-ForHealth`，`:144` 失败直接 `Exit-With 5`，中间无 `nssm remove` | `Wait-ForHealth` 失败时执行 `nssm remove <name> confirm` 回滚（或用 `try/finally` + `-SkipStart` 两阶段）；`:186-187` 改为"存在则提供 `-Force` 重装"而不是直接退出 |
| **P1-6** | `deploy/windows/install-service.ps1:196-213` | 服务账户未指定，`nssm install` 默认 LocalSystem；服务进程拥有本机最高权限 | 全文无 `ObjectName`/`-ServiceAccount`；`nssm set <name> ObjectName` 未出现 | 增加 `nssm set <name> ObjectName "NT AUTHORITY\NetworkService"`（或专用低权账户），并对 `data/`、`logs/` 授权；`Root` 安装在用户目录时尤其需要 |
| **P2-14** | `deploy/systemd/cx-voiceworkstation.service:67-72` | 安全基线不完整 | 只有 `NoNewPrivileges/PrivateTmp/ProtectSystem=full/ProtectHome`；缺 `ProtectKernelTunables`、`ProtectKernelModules`、`ProtectControlGroups`、`PrivateDevices`、`RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`、`UMask=0077` | 按加固模板补齐；`ProtectSystem=full` 已让 `/opt` 可写，配合 `ReadWritePaths=/opt/cx-voiceworkstation/{data,logs}` 更精准 |
| **P2-15** | `service:18`（注释授权 `engines` 只读）对比 `tools/install_svc_engine.py` 写入 `engines/<id>/` | 文档建议的只读授权与"在线/离线安装要写 engines"互斥；按文档部署后安装 API 必然失败 | `service:18` `chown -R root:cxvws engines && chmod -R g+rX`；`install_svc_engine.py:193` `engine_root.mkdir` + `:336-345` 原子 rename 均需写权限 | 明确"引擎目录由 root/安装器维护、服务账号只读"，并在文档写明"安装引擎请以 root 执行 CLI，不要走 HTTP 安装 API"；或为安装器单独开可写子目录 |
| **P3-4** | `deploy/windows/install-service.ps1:151` | `sc.exe` 回退路径的 `binPath` 用 `cmd /c ... && set PYTHONPATH={0} ...` 拼装，路径含空格/`&` 即被截断或注入 | `-f $Root, $dataRoot, $engineRoot, $Python, $Port` 逐个裸拼，仅整体加了一对引号 | 改 `set "PYTHONPATH=%s"` 形式并整体转义；或直接放弃 `sc.exe` 回退，只保留 NSSM/任务计划两条路 |
| **P3-5** | `deploy/windows/install-service.ps1:22-30` | 无 `upgrade`/`reconfigure` 动作，版本升级必须 `uninstall` + `install`（会丢服务注册的端口/根目录等参数） | `ValidateSet('install','start','stop','status','uninstall')` | 增加 `update`：`nssm stop` → 覆盖 `Application`/`AppParameters` → `nssm start`；保持服务 SID 与注册表不变 |
| **P3-6** | `deploy/systemd/cx-voiceworkstation.service:50-51` | `ExecStart` 用反斜杠续行（systemd 支持），但无 `ExecStartPre` 校验解释器/工作目录存在，缺 venv 时报 `status=203/EXEC` 且无指引 | 无 `ConditionPathExists` 或 `ExecStartPre=/bin/test -x ...` | 加 `ConditionPathExists=/opt/cx-voiceworkstation/.venv/bin/python` 与 `ExecStartPre` 打印缺失提示 |

### 2.5 Docker（维度 5）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1-7** | `Dockerfile:30`、`:77`（全文无 `USER`） | 容器以 root 运行，且 `../data` 是宿主目录挂载，容器产物在宿主上属 root 所有 | `FROM python:3.11-slim` 后无任何 `USER`/`useradd`；`compose.yml:32` `../data:/app/data`（非命名卷） | `RUN useradd -u 10001 -m app` + `USER app`，并在 `RUN mkdir` 后 `chown -R app /app/data /app/dist`；或改用命名卷 |
| **P1-8** | `deploy/compose.yml:23-24` | 端口发布到 `0.0.0.0`，与服务"无鉴权、仅本机"的既定安全口径冲突 | `ports: - "8200:8200"`（无 `127.0.0.1:` 前缀）；对比 `service:51` 的 `--host 127.0.0.1` 与 `Dockerfile:8-9` 的注释 | 改为 `- "127.0.0.1:8200:8200"`，在文件注释写明"需要局域网访问时显式改，并自行加反代鉴权" |
| **P2-16** | `Dockerfile:52-59` | 镜像未 COPY `config.default.json`，容器内改由 dataclass 兜底 → 若干默认值与文档/宿主机不一致 | `config.py:15` `_DEFAULT_CONFIG_PATH = _BASE_DIR/"config.default.json"`；`Dockerfile` 只 COPY `requirements.txt/workstation/contracts/frontend/dist`。后果：`audio_edit.ffmpeg_path` 仍为 `tools/ffmpeg/bin/ffmpeg.exe`（`config.py:142`）→ 容器内 MP3 导出恒 503（`api/exports.py:106-124`）、混音退化为 numpy 路径（`timeline_mixer.py:195`）；`server.cors_origins` 保留 `"null"`（`config.py:25-33`） | `COPY config.default.json /app/`，并在 compose 用 `CXO_VWS_FFMPEG_PATH=/usr/bin/ffmpeg` 覆盖 |
| **P2-17** | `deploy/compose.yml:34` | `../engines` 以 `:ro` 挂载，与 compose 自己的注释"安装引擎"及在线安装 API 互斥 | `:34` `../engines:/app/engines:ro`；`POST /api/svc/engines/{id}/install` 需写 `engines/<id>/`（`install_svc_engine.py:193,336`） | 拆成两个挂载：`../engines:/app/engines:ro` + `../engines-incoming:/app/engines-incoming:rw`，或文档明确"容器内禁止安装引擎" |
| **P3-7** | `.dockerignore`（全文） | 构建上下文未排除 `.trae/`（11.8 MB、455 文件）与 `docs/`（4.5 MB），内部规则/审查报告进入构建上下文 | `.trae` 不在排除表；`.screenshots`/`.trae-html-share-packages` 同样未列 | 加 `.trae/`、`docs/`、`.screenshots/`；`.dockerignore` 已有 `.git/`/`vendor/`/`engines/`/`node_modules/` 收益明显，补齐即可 |
| **P3-8** | `desktop/electron-builder.yml:41-48` | 桌面安装包**排除** `tools/ffmpeg/`，但默认配置指向 `tools/ffmpeg/bin/ffmpeg.exe` → 装后 MP3 导出/混音加速缺失 | `:45` `- "!ffmpeg/**"`；`config.default.json:115` `"ffmpeg_path": "tools/ffmpeg/bin/ffmpeg.exe"`；`api/exports.py:106-124` 按该路径存在性判定 503 | 要么把 ffmpeg 作为 `extraResources` 打包（体积 +178 MB，需产品决策），要么在首启向导中显式提示"MP3 导出不可用"并在安装包 README 写明 |

### 2.6 启动脚本健壮性（维度 7）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P1-9** | `start.bat:33`、`start-mcp.bat:20`、`start-dev.bat:17` | 解释器路径未加引号，安装路径含空格（`C:\Program Files\...`、`C:\Users\Zhang San\...`）即启动失败 | `set "PYTHON_EXE=%~dp0.venv\Scripts\python.exe"` 赋值带引号，但调用处 `%PYTHON_EXE% -m uvicorn ...` 无引号（对比 `install-offline.bat:81` 正确使用 `"%PYRUN%"`） | 统一改为 `"%PYTHON_EXE%" -m uvicorn ...`；`py -3.13` 这类带空格命令需单独分支处理 |
| **P2-18** | `start.bat:17-19` | 解释器链含开发机专属路径 `C:\CX-O\py311`，交付到他人机器时若该路径不存在则静默回退全局 python（版本可能不符） | `:17` `if exist "C:\CX-O\py311\Scripts\python.exe"`；全局回退 `:20-29` 只校验 `python --version` 可执行，不校验版本 | 回退到全局 python 时增加 3.13 断言（与 `install-offline.bat:45` 一致）；删除硬编码的 `C:\CX-O\py311`，改为 `.venv → vendor → py -3.13 → python` 顺序 |
| **P2-19** | `start.bat:31`、`start.bat:33` | 无端口占用检测、无 `data/` 可写检测；端口被占时只看到 uvicorn 报错 + `pause` | `:31` `set PYTHONPATH=%CD%` 后直接启动；全文件无 `netstat`/`tasklist` | 启动前探测 8200：占用时提示"端口被占用，请关闭旧实例或改用 8201"（`desktop.port_range` 已支持 8200–8210） |
| **P3-9** | `start-dev.bat:18` | 前端启动未校验 `node_modules` 是否存在，`npm run dev` 失败信息对非开发者不友好 | `start "VWS Frontend" cmd /k "cd /d %CD%\frontend && npm run dev"` | 先 `if not exist node_modules echo 请先运行 install-offline.bat` |

### 2.7 安全（维度 6）

| 严重度 | 位置 (file:line) | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| **P2-20** | `tools/setup_separation.py:43-44`、`:79-84` | 第三方引擎克隆无 commit pin、无校验，`--depth 1` 取默认分支最新提交 | `git clone --depth 1 <url> <dir>`；`_DEMUCS_REPO_URL`/`_AUDIODEP_REPO_URL` 均指向默认分支 | 与 `svc_engines/base.py:194-235` 对齐：`git init/fetch --depth 1 origin <40位commit>/checkout --detach/rev-parse` 并回验 |
| **P2-21** | `tools/svc_engines/base.py:72-78`、`:353`、`:407-409` | 权重哈希可选，空串表示"下载后仅记录实际哈希"（TOFU），首发下载不校验 | `if expected_sha256 and actual != expected_sha256.lower()` → 空串直接放行 | 打包/插件声明改为必填（`is_commit_sha` 同级校验），缺失即 `InstallError`；首次抓取后写回 lock 需人工确认 |
| **P3-10** | `deploy/windows/install-service.ps1`（全文）、`install-offline.bat`（全文）、`start*.bat`（全文） | 未发现硬编码密钥/默认口令，也未使用 `-ExecutionPolicy Bypass`（符合要求） | 全文检索无 `password`/`token`/`secret`/`-ExecutionPolicy`；`Assert-Administrator` 用 `IsInRole` 正向判断（`:50-56`） | 保持；建议在 `deploy/README` 加一句"禁止在此目录放置凭据文件" |
| **P3-11** | `config.default.json:6`、`:12`、`:17,19,62,88`、`:144-148` | 交付默认配置携带开发机绝对路径与 `debug: true`；`updater.public_key` 为空 | `"debug": true`；`cors_origins` 含 `"null"`；`models_dir: "C:\\CX-O\\CXO-ModelStation\\..."`；`updater.feed_url/public_key` 均为 `""` | `debug` 默认改 `false`；绝对路径改为空串 + `README` 说明如何指向；更新器公钥随发布流程注入（当前空值意味着更新器只能靠 HTTPS 兜底） |
| **P3-12** | `desktop/electron-builder.yml:52-71` | Windows 包无 Authenticode 签名配置，NSIS 允许提权 | `win:` 段只有 `icon/extraResources/target`，无 `certificateFile/signingHashAlgorithms`；`nsis.allowElevation: true`（`:76`） | 属 `AGENTS.md` §7.6 已声明的"未实跑/无证书"项；发布前补证书并在 `verify_offline` 增加"产物签名存在性"检查（可选） |

---

## 三、依赖一致性差异表

### 3.1 后端（声明 vs 实际）

| 依赖 | pyproject.toml | requirements.txt | `workstation/` 实际 import | wheelhouse 实际 | 结论 |
|---|---|---|---|---|---|
| anyio | `>=3.7` | `>=4.0` | ✅ | 4.15.1 | 下限冲突 |
| jsonschema | `>=4.0` | `>=4.20` | ✅ | 4.26.0 | 下限冲突 |
| music21 | `>=9.1` | `>=9.0` | ✅ | 10.5.2 | 下限冲突（方向相反） |
| librosa | `>=0.11` | `>=0.10` | ✅ | 1.0.0 | 下限冲突（方向相反） |
| fastapi | ❌ 未声明 | `>=0.115` | ✅ | 0.162.0 | pyproject 缺失 |
| uvicorn | ❌ | `>=0.30` | ✅ | 0.54.0 | pyproject 缺失 |
| pydantic | ❌ | `>=2.7` | ✅ | 2.14.2 | pyproject 缺失 |
| soundfile | ❌ | `>=0.12` | ✅ | 0.14.0 | pyproject 缺失 |
| numpy | ❌ | `>=1.26` | ✅ | 2.5.4 | pyproject 缺失 |
| httpx | ❌ | `>=0.27` | ✅ | 0.28.1 | pyproject 缺失 |
| mcp | ❌ | `>=1.0` | ✅（缺失时降级手写 JSON-RPC） | 2.3.0 | pyproject 缺失 |
| referencing | ❌ | `>=0.30` | ✅ | 0.37.0 | pyproject 缺失 |
| python-multipart | ❌ | `>=0.0.9` | 未直接 import（FastAPI 表单隐式） | 0.0.33（freeze 记 0.0.32） | 隐式依赖，版本漂移 |
| pytest / pytest-asyncio | ❌ | ✅（测试） | 仅 tests | 9.2.0 / 1.4.1 | 生产清单混入测试依赖 |
| zstandard | ❌ | ❌ | `build_enginepack.py:125` 动态 import | 无 wheel | 未声明的可选依赖 |
| starlette / pydantic_core 等 | — | 传递依赖 | — | starlette 1.10.0 等 | 仅靠传递解析，未锁 |

补充：`vendor/wheelhouse-manifest.txt` 与 `vendor/wheelhouse/*.whl` 已不一致（67 行 vs 76 个 wheel；`python_multipart`、`platformdirs` 版本不同；`cryptography/pyjwt/pywin32/sse_starlette/truststore/httpx2/httpcore2/mcp_types` 未入 freeze），说明该 freeze 快照在新增 wheel 后未重新生成。

### 3.2 前端 / 桌面

| 项 | 结论 |
|---|---|
| `frontend` dependencies | 10 个运行时包，与 `src` 实际 import 一致（`react/react-dom/zustand/dockview/vexflow/tone/wavesurfer.js/lucide-react/@tanstack/react-query/@vexflow-fonts/bravura`），无运行时包误放 dev |
| `frontend` devDependencies | 24 个构建/测试包（`vite/typescript/vitest/@playwright/test/@testing-library/*/eslint/tailwindcss/postcss/jsdom/openapi-typescript/@axe-core/playwright`），归类正确 |
| `frontend` 版本策略 | 全部 `^` 范围，锁定依赖 `package-lock.json`（其 sha256 已进入 npm 缓存清单与 build-info），但无 `engines`/`packageManager` 字段 → node/npm 大版本漂移无保护 |
| `desktop` | 仅 devDependencies（`electron ^33.0.0`、`electron-builder ^25.1.8`、`@playwright/test`、`playwright`）；运行时只用 Node 内建，与 `desktop/README` 的"不得引入运行时依赖"一致 |
| Python 版本口径 | 声明 `>=3.10`（`pyproject.toml:5`）／Docker 3.11（`Dockerfile:30`）／wheelhouse + 桌面壳 3.13（`install-offline.bat:45`、`desktop/lib/python.js:85`）／build-info 记录 3.14.4（`frontend/build-info.json:23`）——四处不一致 |

---

## 四、亮点

| 亮点 | 位置 | 说明 |
|---|---|---|
| enginepack 校验链完整且 fail-closed | `tools/verify_enginepack.py:203-378` | INDEX sha256/size 比对 → 未签名按 `require_signature`（默认 true，配置读不到时也返回 true，`:74-81`）直接失败 → lock schema 校验 → 逐文件 size+sha256 → **未登记文件检测**（`:334-342`）→ 差分包 deletions 冲突检测（`:361-365`） |
| 解包防穿越用对了机制 | `tools/build_enginepack.py:226-244` | `extractall(dest, filter="data")`，拒绝绝对路径/越界/设备文件；`create_archive` 按排序后的成员列表打包（`:203-206`）保证包内容顺序稳定 |
| 引擎安装的原子性与"不写假 ready" | `tools/install_svc_engine.py:191-200`、`:336-345`、`:502-511`、`:320-333` | staging + backup + 原子 rename；失败回滚并把 backup 拷回；`engine.json` 只在全部校验通过后 tmp+`os.replace` 写入，失败路径**绝不写 manifest**，避免 `/api/svc/engines` 假 ready |
| 在线安装强制 commit pin | `tools/svc_engines/base.py:194-235` | 拒绝全零占位、拒绝"非 40 位 hex 且无 ref"、`rev-parse HEAD` 后与实际 pin 逐字比对，不一致即 `InstallError` |
| 差分包的"应用后仍等于目标整包"验证 | `tools/install_svc_engine.py:486-491` | 应用后重算全量 payload 哈希与目标 lock 逐项比对，符合 `AGENTS.md` §7.3 的冻结语义 |
| 前端离线可用性有专门的"外链登记制" | `tools/verify_offline.py:290-354` + `vendor/offline-exceptions.json` | html 禁止外链；js/css 的 CDN 域名必须登记且要用 `context_regex` 命中上下文才降级为 WARN，未登记直接 FAIL；豁免项带 `owner_task` 与失效条件 |
| npm 缓存可追溯 | `tools/build_offline_manifest.py:275-328` | 从 `_cacache/index-v5` 反解 tarball URL 并与 `package-lock.json` 的 sha256 绑定，`verify_offline.py:226-275` 反向核对（实测 hash 一致） |
| Dockerfile 把"为什么这样做"写清了 | `Dockerfile:1-28` | 解释了绕开 `workstation.main.main()` 的原因（`ServerConfig.host` 无环境变量覆盖路径）、为何不 COPY engines、为何用 apt ffmpeg、为何单 worker；`.dockerignore` 与 COPY 清单严格对齐（`:52-59` vs `.dockerignore:1-59`），无"COPY 被 ignore 掉的路径"这类常见坑 |
| systemd 单元带最小安全基线 | `deploy/systemd/cx-voiceworkstation.service:67-72` | `NoNewPrivileges` / `PrivateTmp` / `ProtectSystem=full` / `ProtectHome`，并给出安装/卸载/校验的完整步骤注释（`:4-35`） |

---

## 五、未覆盖部分

| 未覆盖项 | 原因 | 补齐方式 |
|---|---|---|
| 实际 `docker build` / `docker compose up` | 本机无 Docker 守护进程 | 需在 Linux 主机执行：`docker compose -f deploy/compose.yml up -d --build` 后跑 `curl /health`、`/ui/`、`/mcp` initialize，并检查 `/app/data` 属主 |
| `install-offline.bat` 实跑 | 会删除并重建 `.venv`/`node_modules`（破坏性），且本机解释器为 3.14 必然在版本闸门失败 | 在干净 3.13 机器上以 `--no-pause` 跑，观察退出码与后续 `verify_offline` 结果 |
| `install-service.ps1` 实跑 | 需管理员 + 本机无 NSSM | 在测试机放 `tools/nssm/nssm.exe` 后跑 `install` / `status` / `uninstall`（`--clean-data` 分支按 `AGENTS.md` §7.6 不执行） |
| systemd 真实加载 | 本机无 systemd | Linux 主机 `systemctl start` + `journalctl -u` 验证 `ExecStart` 续行与 `ProtectSystem=full` 下 `/opt` 可写性 |
| enginepack 真实构建/签名 | 无真实权重、无 minisign、无证书 | 属 `AGENTS.md` §7.6 已登记"未实跑"；synthetic 链路仅证明形状 |
| `MANIFEST.sha256`（2.6 MB / 18480 条）逐条复核 | 体量过大 | 已做头部抽样（5 条）、按前缀聚合统计、与磁盘文件计数交叉；未逐条重算哈希 |
| `vendor/` 内 23860 + 878 + 260 个文件的**内容**审计 | 体量（约 2.5 GB） | 仅做目录用途判断与"是否进清单"核对；Python 运行时/编译器二进制未做二进制层审计 |
| `tools/bench_api.py`（16.7 KB）、`tools/bench_waveform.py`（8.1 KB）逻辑审查 | 开发期基准工具，不参与构建/交付链 | 仅确认其 import（`workstation`/`numpy`/`soundfile`）与不写入 `data/` 生产目录之外的持久路径；若需纳入性能基线证据链需另立审查 |
| 前端 `@vexflow-fonts/bravura` 的实际加载路径（是否走 CDN 常量） | 与 `vendor/fonts/` 占位状态耦合 | 由 `docs/review-20261128/05`、`06`（前端域）与 `vendor/offline-exceptions.json` 的 T6 登记共同覆盖，本报告不重复 |
