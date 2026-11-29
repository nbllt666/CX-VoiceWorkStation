# CX-O VoiceWorkStation 作曲/翻唱CXFC 服务镜像
# change-id: organize-per-service-docker-deploy（Task 3）/ 服务态分发（Task 7）
#
# 容器入口说明（为何绕开 workstation.main 的 main()）：
#   workstation/main.py 的 main() 从 settings.server.host 取监听地址，ServerConfig 默认
#   127.0.0.1，且当前代码没有该字段的环境变量覆盖路径。若用 `python -m workstation.main`
#   进入容器（触发 main()），uvicorn 只绑定容器内回环地址，
#   宿主机映射端口不可达。因此 CMD 直接使用 uvicorn CLI 指定 0.0.0.0:8200，
#   不修改服务源码（config.py 的 127.0.0.1 默认保持，裸机启动行为不变）。
#
# 平台相关依赖边界：
#   - Windows 专用 tools/ffmpeg/（自包含 FFmpeg full-shared DLL，约 178MB）**不进镜像**：
#     且 .dockerignore 排除 tools/ffmpeg/。vocal_separator._subprocess_env() 在
#     tools/ffmpeg/bin 不存在时原样继承环境变量，因此 Linux 容器自动改用下方 apt 安装的系统 ffmpeg。
#   - SoundFont（music.soundfont_path）不在镜像内，需外部挂载 .sf2 并在配置中指向它；
#     缺失时伴奏渲染抛出 AccompanimentError（fluidsynth 已随镜像安装）。
#   - **引擎与权重不随镜像分发**：`/app/engines`（sovits_svc / seed-vc / yingmusic-svc /
#     demucs / AudioSep）必须在运行时以卷挂载（见 deploy/compose.yml 的 `../engines:/app/engines`）。
#     未挂载时镜像只创建空目录，`/api/svc/engines` 三引擎按现码返回 ready=false + reasons，
#     相关端点 503，不影响服务启动与 /health、/ui/、/mcp。
#
# 契约：workstation/contracts.py 以 `<项目根>/contracts` 为唯一真相源，因此必须 COPY
#       contracts/，否则依赖契约的端点/校验在容器内直接启动失败。
# 前端：main.py 在 `<项目根>/frontend/dist/index.html` 存在时挂载 /ui；COPY 构建产物以
#       提供浏览器入口（node_modules / 源码不进镜像）。
#
# 备注：requirements.txt 含测试依赖（pytest），此处按清单全量安装以保证与 CI 解释器一致，
#       镜像体积与攻击面属已知项。

# 基础镜像：精确到 patch 的 bookworm 变体（与项目 venv CPython 3.13.9 一致），
# 避免 `python:3.11-slim` 这类浮动 tag 让同一 commit 在不同日期构建出不同运行时（审查报告 #61）。
# TODO(digest)：更严格的做法是 `python:3.13.9-slim-bookworm@sha256:<digest>`；
# 本轮离线环境无法查询 registry digest，故先锁定精确 patch tag，
# digest 锁定待联网后校准（校准命令：docker manifest inspect python:3.13.9-slim-bookworm）。
FROM python:3.13.9-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/app

# ffmpeg：vocal_separator / 音频解码的系统依赖（容器内替代 Windows tools/ffmpeg）
# fluidsynth：伴奏渲染子进程（accompaniment.py 依赖其在 PATH 中）
# libsndfile1：soundfile（librosa 读写音频）的底层库
# curl：HEALTHCHECK 与 compose 健康探针使用
# Acquire::Retries：deb.debian.org 偶发 502/超时，重试避免整层失败
RUN apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=60 update \
    && apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=60 install -y --no-install-recommends \
        ffmpeg \
        fluidsynth \
        libsndfile1 \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install -r requirements.txt

COPY workstation /app/workstation
# 冻结契约（12 文件）；缺失会导致契约解析/校验路径在容器内失败
COPY contracts /app/contracts
# 浏览器入口 /ui/（仅 dist 构建产物）
COPY frontend/dist /app/frontend/dist

# 运行时目录：
#   engines/            外部挂载（引擎与权重不随镜像分发，需挂载 /app/engines）
#   data/voice_refs     音色库（data/ 由 compose 卷覆盖）
#   dist/enginepacks    enginepack 离线包产物
#   logs/               服务日志（service.out/err、诊断与 SVC 子进程日志）
RUN mkdir -p /app/engines \
        /app/data/voice_refs /app/data/songs /app/data/svc-results \
        /app/data/input /app/data/separation /app/data/voice_profiles \
        /app/data/projects \
        /app/dist/enginepacks \
        /app/logs

# 12#P1-7：非 root 运行（构建期仍以 root 装 apt/pip）。
# 只把**运行时写入点**交给 app：data（草稿/任务/产物/音色库）、engines（引擎安装落盘与
# engine.json）、logs（日志与滚动）、dist（enginepack 产物）。/app 本体保持 root 只读，
# 配合 PYTHONDONTWRITEBYTECODE=1 不会产生 .pyc 写入。
# --create-home 提供可写 HOME（matplotlib/librosa/HF 缓存等默认落 HOME）。
# CMD 的 --workers 1 与写目录不受影响（uid 仅影响权限，不改变进程模型）。
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin app \
    && chown -R app:app /app/data /app/engines /app/logs /app/dist

USER app

EXPOSE 8200

HEALTHCHECK --interval=30s --timeout=10s --retries=5 --start-period=120s \
    CMD curl -fsS http://127.0.0.1:8200/health || exit 1

# 单 worker：MCP 会话、草稿注册表、诊断环均为进程内状态（spec 运行约束）
CMD ["uvicorn", "workstation.main:app", "--host", "0.0.0.0", "--port", "8200", "--workers", "1"]
