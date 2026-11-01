# CX-VoiceWorkStation

独立运行的作曲 / 翻唱工作站：FastAPI 后端 + 全新自研专业 DAW 前端 + MCP / CXFC 双协议。

> 本服务从 CX-O 单体仓迁出，契约、数据与引擎均自包含在项目内；外部模型 / 声库为只读依赖。

## 能力

- 作曲：五线谱总谱编辑器、20 命令草稿总线、GM 128 伴奏轨、自动编曲、撤销/重做、校验与合成。
- 音频工程：多轨时间线、导入/录制、切割/修剪、淡入淡出、增益、静音/独奏、本地监听、服务端混音导出。
- 翻唱：受控上传、音域分析、推荐转调、SVC 推理；双人合唱：分离 → 分析 → 双声部推理 → 混音。
- 媒体：歌曲库、音频库（songs / svc-results / duet / projects）、波形峰值、导出 WAV/MIDI/MusicXML（MP3 视 ffmpeg 而定）。
- 协议：CXFC 插件（`/tools` `/skills` `/call` + 注册心跳）；MCP（stdio + Streamable HTTP `/mcp`），18 工具 / 3 prompts / 3 resources。
- 体验：dockview 可拖拽工作区、深浅主题、zh-CN/en-US、快捷键与命令面板、基础无障碍。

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

## 启动

| 场景 | 命令 |
|------|------|
| 生产（后端 + 已构建前端） | `start.bat` → http://127.0.0.1:8200/ui/ |
| 开发（后端 + Vite dev） | `start-dev.bat` → http://127.0.0.1:5173 |
| MCP stdio | `start-mcp.bat`（需先启动后端） |

要求：单 worker（`--workers 1`）。内存草稿注册表与流水线单例不跨进程。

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

不提供鉴权 / 账号 / 公网防护；默认只绑定 `127.0.0.1`。请勿直接暴露到不可信网络；远程部署的安全由使用者自行负责。

## 测试

```bat
.venv\Scripts\python -m pytest -q
.venv\Scripts\python tools\verify_migration.py
.venv\Scripts\python tools\verify_offline.py
cd frontend && npm run typecheck && npm run test && npm run build
```

## 目录

```text
workstation/   FastAPI 后端（api / music / services / protocols / mcp / events / jobs / projects / audio）
contracts/     冻结契约（既有 6 文件 + 协议/音频工程/配置 schema）
frontend/      React + Vite 前端（dist 入仓）
vendor/        离线 wheelhouse / npm cache / 字体 / 音色
data/          草稿、歌曲、上传、分离、工程等运行数据
engines/       demucs / AudioSep（第三方，独立环境）
tools/         迁移/离线校验、ffmpeg、分离引擎安装脚本
```
