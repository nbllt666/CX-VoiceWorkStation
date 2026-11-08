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

FROM python:3.11-slim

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
RUN mkdir -p /app/engines \
        /app/data/voice_refs /app/data/songs /app/data/svc-results \
        /app/data/input /app/data/separation /app/data/voice_profiles \
        /app/data/projects \
        /app/dist/enginepacks

EXPOSE 8200

HEALTHCHECK --interval=30s --timeout=10s --retries=5 --start-period=120s \
    CMD curl -fsS http://127.0.0.1:8200/health || exit 1

# 单 worker：MCP 会话、草稿注册表、诊断环均为进程内状态（spec 运行约束）
CMD ["uvicorn", "workstation.main:app", "--host", "0.0.0.0", "--port", "8200", "--workers", "1"]
