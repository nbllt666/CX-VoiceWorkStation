# vendor/ — 离线依赖物料（Task 13）

断网环境安装所需的一切二进制物料都在本目录；不含任何伪造/占位大文件。

| 目录 / 文件 | 内容 | 状态 |
|------------|------|------|
| `wheelhouse/` | 67 个 wheel（cp313-win_amd64 + 纯 py），覆盖 `requirements.txt` | 完整 |
| `wheelhouse-manifest.txt` | `.venv` 的 `pip freeze` 快照（含间接依赖版本） | 完整 |
| `npm-cache/` | npm 缓存（`_cacache`，381 个 tarball），供 `npm ci --offline` | 完整 |
| `npm-cache-manifest.json` | `package-lock.json` 哈希 + 缓存 tarball 清单 | 完整 |
| `python-3.13/` | 可移植 CPython 运行时 | **缺失（WARN）**，见其 README |
| `fonts/` | UI / VexFlow 乐谱字体 | 占位，见其 README（T6 落地） |
| `soundfonts/` | fluidsynth 所需 `.sf2` | 占位，见其 README |
| `offline-exceptions.json` | 外链扫描登记豁免表（当前仅 VexFlow 字体 HOST_URL 常量） | 生效 |

## 常用命令（项目根执行）

```bat
REM 1) 生成/刷新清单与构建元数据（任何一次 npm run build 之后都要重跑）
.venv\Scripts\python.exe tools\build_offline_manifest.py --all

REM 2) 校验离线包（硬校验全过才退出 0；Python 运行时缺失只 WARN）
.venv\Scripts\python.exe tools\verify_offline.py

REM 3) 确定性构建检查（两次干净构建逐文件哈希比对）
.venv\Scripts\python.exe tools\check_reproducible_build.py

REM 4) 断网安装（建立 .venv + node_modules 并自动校验）
install-offline.bat
```

## 新增物料时的刷新方式（需联网）

```bat
.venv\Scripts\python.exe -m pip download -r requirements.txt -d vendor\wheelhouse --only-binary=:all:
.venv\Scripts\python.exe -m pip freeze > vendor\wheelhouse-manifest.txt
npm --prefix frontend ci --cache vendor\npm-cache --prefer-offline
.venv\Scripts\python.exe tools\build_offline_manifest.py --npm-cache-manifest --build-info
.venv\Scripts\python.exe tools\build_offline_manifest.py
```

> `frontend/dist` 与 `frontend/build-info.json`、`MANIFEST.sha256`、`checksums.sha256` 是快照绑定的：
> 任何前端源码/依赖变更并重新构建后，必须按上面第 1 步重跑，否则 `verify_offline.py`
> 的「dist ↔ build-info」与两份 sha256 清单会正确判 FAIL。
