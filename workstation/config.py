"""CX-VoiceWorkStation 配置模块（config.default.json + config.json + 环境变量三层合并）。

外部资源默认值只存在于 config.default.json，代码内不含外部仓路径字面量。
"""
from __future__ import annotations

import copy
import json
import os
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import Any, Optional

_BASE_DIR = Path(__file__).parent.parent
_DEFAULT_CONFIG_PATH = _BASE_DIR / "config.default.json"
_USER_CONFIG_PATH = _BASE_DIR / "config.json"


@dataclass
class ServerConfig:
    host: str = "127.0.0.1"
    port: int = 8200
    log_level: str = "INFO"
    debug: bool = True
    cors_origins: list = field(
        default_factory=lambda: [
            "http://localhost:3100",
            "http://127.0.0.1:3100",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ]
    )


@dataclass
class SoVitSSVCConfig:
    enabled: bool = True
    models_dir: str = ""  # 由 config.default.json 填充（外部只读）
    infer_output_dir: str = str(_BASE_DIR / "data" / "svc-results")
    so_vits_svc_dir: str = ""  # 由 config.default.json 填充（外部只读）
    python_path: str = "python"


@dataclass
class AudioUploadConfig:
    max_size_mb: int = 50
    input_dir: str = str(_BASE_DIR / "data" / "input")


@dataclass
class MusicConfig:
    songs_dir: str = str(_BASE_DIR / "data" / "songs")
    soundfont_path: str = ""
    singing_engine: str = "diffsinger"
    diffsinger_dir: str = ""  # 由 config.default.json 填充
    diffsinger_python: str = ""
    voice_bank: str = "0211_opencpop_ds1000_keyshift"
    default_svc_model: str = ""
    # 以下 5 字段对应 contracts/music-config.schema.json 1.1.0 新增项（默认值逐字对齐契约）
    drafts_dir: str = str(_BASE_DIR / "data" / "music" / "drafts")
    draft_ttl_days: int = 7  # 0=不清扫
    undo_stack_limit: int = 100
    default_vocal_gain: float = 1.0
    default_accompaniment_gain: float = 0.8


@dataclass
class CXFCConfig:
    enabled: bool = True
    server_url: str = "http://127.0.0.1:8000"
    auto_register: bool = True
    heartbeat_interval: int = 15
    plugin_name: str = "作曲翻唱CXFC"
    tool_scope: str = "core"  # 发现面：core | full；/call 始终全量


@dataclass
class SeparationConfig:
    enabled: bool = True
    demucs_engine_dir: str = str(_BASE_DIR / "engines" / "demucs")
    audiosep_engine_dir: str = str(_BASE_DIR / "engines" / "AudioSep")
    demucs_python_path: str = "python"
    audiosep_python_path: str = "python"
    device: str = "auto"
    demucs_model: str = "htdemucs"
    audiosep_checkpoint: str = ""
    separation_dir: str = str(_BASE_DIR / "data" / "separation")
    subprocess_timeout_seconds: float = 600.0

    def __post_init__(self):
        if self.device not in ("auto", "cuda", "cpu"):
            self.device = "auto"
        try:
            timeout = float(self.subprocess_timeout_seconds)
        except (TypeError, ValueError):
            timeout = 600.0
        self.subprocess_timeout_seconds = min(max(timeout, 1.0), 3600.0)
        self.audiosep_checkpoint = (self.audiosep_checkpoint or "").strip()


@dataclass
class CoverAnalysisConfig:
    training_data_dir: str = ""  # 由 config.default.json 填充（外部只读）
    voice_profiles_dir: str = str(_BASE_DIR / "data" / "voice_profiles")
    f0_confidence: float = 0.6

    def __post_init__(self):
        try:
            confidence = float(self.f0_confidence)
        except (TypeError, ValueError):
            confidence = 0.6
        self.f0_confidence = min(max(confidence, 0.0), 1.0)


@dataclass
class MCPConfig:
    enabled: bool = True
    http_path: str = "/mcp"
    protocol_version: str = "2025-06-18"
    tool_scope: str = "full"
    session_timeout_seconds: int = 600


@dataclass
class ProtocolsConfig:
    status_enabled: bool = True
    settings_enabled: bool = True


@dataclass
class EventsConfig:
    enabled: bool = True
    ring_size: int = 200
    heartbeat_seconds: int = 15


@dataclass
class ProjectsConfig:
    enabled: bool = True
    data_dir: str = str(_BASE_DIR / "data" / "projects")


@dataclass
class AudioEditConfig:
    enabled: bool = True
    max_upload_mb: int = 200
    ffmpeg_path: str = str(_BASE_DIR / "tools" / "ffmpeg" / "bin" / "ffmpeg.exe")
    mixdown_timeout_seconds: float = 600.0


# 引擎参数结构默认值（具体取值由 config.default.json 提供，测试保证两边一致）
_SVC_ENGINE_DEFAULTS: dict[str, dict] = {
    "sovits_svc": {
        "dir": "",
        "venv_python": "",
        "entry": "",
        "checkpoints": "",
        "device": "auto",
        "timeout_seconds": 300.0,
    },
    "seedvc": {
        "dir": "engines/seed-vc",
        "venv_python": "",
        "entry": "engines/seed-vc/inference.py",
        "checkpoints": "engines/seed-vc/checkpoints",
        "device": "auto",
        "timeout_seconds": 900.0,
    },
    "yingmusic": {
        "dir": "engines/yingmusic-svc",
        "venv_python": "",
        "entry": "",
        "checkpoints": "engines/yingmusic-svc/checkpoints",
        "device": "auto",
        "timeout_seconds": 900.0,
    },
}


@dataclass
class SvcConfig:
    default_engine: str = "sovits_svc"
    engine_root: str = str(_BASE_DIR / "engines")
    data_root: str = str(_BASE_DIR / "data")
    reference_root: str = str(_BASE_DIR / "data" / "voice_refs")
    # 嵌套引擎参数保持项目根相对口径，由 svc.manifest 在运行期解析
    engines: dict = field(default_factory=lambda: copy.deepcopy(_SVC_ENGINE_DEFAULTS))


@dataclass
class VoiceLibraryConfig:
    data_dir: str = str(_BASE_DIR / "data" / "voice_refs")
    min_duration_seconds: float = 8.0
    max_duration_seconds: float = 60.0
    sample_rate: int = 44100
    max_upload_mb: int = 50


@dataclass
class DesktopConfig:
    enabled: bool = False
    tray: bool = True
    autostart: bool = False
    port_range: list = field(default_factory=lambda: [8200, 8210])
    restart: dict = field(
        default_factory=lambda: {
            "backoff_seconds": [1, 2, 4, 8],
            "max_retries": 3,
            "window_seconds": 60,
        }
    )


@dataclass
class UpdaterConfig:
    channel: str = "stable"
    feed_url: str = ""
    public_key: str = ""


@dataclass
class EnginepackConfig:
    dist_dir: str = str(_BASE_DIR / "dist" / "enginepacks")
    index_path: str = str(_BASE_DIR / "dist" / "enginepacks" / "INDEX.json")
    allow_diff: bool = True
    require_signature: bool = True


@dataclass
class WorkstationSettings:
    server: ServerConfig = field(default_factory=ServerConfig)
    sovits_svc: SoVitSSVCConfig = field(default_factory=SoVitSSVCConfig)
    svc: SvcConfig = field(default_factory=SvcConfig)
    audio_upload: AudioUploadConfig = field(default_factory=AudioUploadConfig)
    music: MusicConfig = field(default_factory=MusicConfig)
    cxfc: CXFCConfig = field(default_factory=CXFCConfig)
    separation: SeparationConfig = field(default_factory=SeparationConfig)
    cover_analysis: CoverAnalysisConfig = field(default_factory=CoverAnalysisConfig)
    mcp: MCPConfig = field(default_factory=MCPConfig)
    protocols: ProtocolsConfig = field(default_factory=ProtocolsConfig)
    events: EventsConfig = field(default_factory=EventsConfig)
    projects: ProjectsConfig = field(default_factory=ProjectsConfig)
    audio_edit: AudioEditConfig = field(default_factory=AudioEditConfig)
    voice_library: VoiceLibraryConfig = field(default_factory=VoiceLibraryConfig)
    desktop: DesktopConfig = field(default_factory=DesktopConfig)
    updater: UpdaterConfig = field(default_factory=UpdaterConfig)
    enginepack: EnginepackConfig = field(default_factory=EnginepackConfig)


# ---------------------------------------------------------------------------
# 配置加载：default.json → config.json → 环境变量
# ---------------------------------------------------------------------------

# 环境变量 → (配置段, 字段)
_ENV_MAP: dict[str, tuple[str, str]] = {
    "CXO_VWS_HOST": ("server", "host"),
    "CXO_VWS_PORT": ("server", "port"),
    "CXO_VWS_LOG_LEVEL": ("server", "log_level"),
    "CXO_VWS_CORS_ORIGINS": ("server", "cors_origins"),
    "CXO_VWS_MODELS_DIR": ("sovits_svc", "models_dir"),
    "CXO_VWS_SOVITS_DIR": ("sovits_svc", "so_vits_svc_dir"),
    "CXO_VWS_SINGING_ENGINE": ("music", "singing_engine"),
    "CXO_VWS_DIFFSINGER_DIR": ("music", "diffsinger_dir"),
    "CXO_VWS_DIFFSINGER_PYTHON": ("music", "diffsinger_python"),
    "CXO_VWS_TRAINING_DATA_DIR": ("cover_analysis", "training_data_dir"),
    "CXO_VWS_MCP_ENABLED": ("mcp", "enabled"),
    "CXO_VWS_MCP_TOOL_SCOPE": ("mcp", "tool_scope"),
    "CXO_VWS_CXFC_TOOL_SCOPE": ("cxfc", "tool_scope"),
    "CXO_VWS_FFMPEG_PATH": ("audio_edit", "ffmpeg_path"),
    "CXO_VWS_PROJECTS_DIR": ("projects", "data_dir"),
    "CXO_VWS_SVC_DEFAULT_ENGINE": ("svc", "default_engine"),
    "CXO_VWS_ENGINE_ROOT": ("svc", "engine_root"),
    "CXO_VWS_DATA_ROOT": ("svc", "data_root"),
    "CXO_VWS_VOICE_LIBRARY_DIR": ("voice_library", "data_dir"),
}


# 仅这些字段是文件系统路径，需要锚定项目根；python_path/http_path 等不是路径
_PATH_FIELD_NAMES = {
    "models_dir",
    "infer_output_dir",
    "so_vits_svc_dir",
    "input_dir",
    "songs_dir",
    "drafts_dir",
    "soundfont_path",
    "diffsinger_dir",
    "demucs_engine_dir",
    "audiosep_engine_dir",
    "audiosep_checkpoint",
    "separation_dir",
    "training_data_dir",
    "voice_profiles_dir",
    "ffmpeg_path",
    "data_dir",
    "engine_root",
    "data_root",
    "reference_root",
    "dist_dir",
    "index_path",
}


def _read_json(path: Path) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _resolve_path(value: str) -> str:
    """相对路径锚定项目根；绝对路径原样返回。"""
    if not value:
        return value
    candidate = Path(value)
    if candidate.is_absolute():
        return str(candidate)
    return str(_BASE_DIR / candidate)


def _coerce(value: Any, current: Any, target_type: type) -> Any:
    if target_type is float:
        try:
            return float(value)
        except (TypeError, ValueError):
            return current
    if target_type is int:
        try:
            return int(value)
        except (TypeError, ValueError):
            return current
    if target_type is bool:
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            return value.strip().lower() in ("1", "true", "yes", "on")
        return bool(value)
    if target_type is list:
        if isinstance(value, list):
            return value
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return current
    return value


def _deep_merge(current: dict, incoming: dict) -> dict:
    """字典字段深合并（保留未覆盖键），用于 svc.engines 与 desktop.restart。"""
    merged = dict(current)
    for key, value in incoming.items():
        base = merged.get(key)
        if isinstance(base, dict) and isinstance(value, dict):
            merged[key] = _deep_merge(base, value)
        else:
            merged[key] = value
    return merged


def _merge_section(instance: Any, data: dict) -> None:
    for f in fields(instance):
        if f.name not in data:
            continue
        value = data[f.name]
        if f.name in _PATH_FIELD_NAMES and isinstance(value, str):
            value = _resolve_path(value)
        current = getattr(instance, f.name)
        if isinstance(current, dict) and isinstance(value, dict):
            setattr(instance, f.name, _deep_merge(current, value))
            continue
        target_type = type(current)
        setattr(instance, f.name, _coerce(value, current, target_type))


def _apply_file(settings: WorkstationSettings, data: dict) -> None:
    for section_name, section_data in data.items():
        section = getattr(settings, section_name, None)
        if section is None or not isinstance(section_data, dict):
            continue
        _merge_section(section, section_data)


def _apply_env(settings: WorkstationSettings, environ: dict) -> None:
    for env_name, (section_name, field_name) in _ENV_MAP.items():
        if env_name not in environ:
            continue
        section = getattr(settings, section_name)
        current = getattr(section, field_name)
        value = _coerce(environ[env_name], current, type(current))
        if field_name in _PATH_FIELD_NAMES and isinstance(value, str):
            value = _resolve_path(value)
        setattr(section, field_name, value)


_settings: Optional[WorkstationSettings] = None

# 用户配置路径环境变量：`CXO_VWS_CONFIG_PATH` 为正式名，`CXO_VWS_USER_CONFIG` 保留兼容
# （桌面壳 desktop/lib/backend.js 与 tests/conftest.py 仍按旧名注入，不可删除）。
_USER_CONFIG_ENV_NAMES: tuple[str, ...] = ("CXO_VWS_CONFIG_PATH", "CXO_VWS_USER_CONFIG")


def _user_config_path() -> Optional[Path]:
    """用户配置路径。

    优先级：`CXO_VWS_CONFIG_PATH` > `CXO_VWS_USER_CONFIG` > 默认 `<项目根>/config.json`。
    - 任一变量被设为空串 → 返回 None（跳过用户配置，供测试/受控部署使用）；
    - 全部未设置 → 返回默认路径（默认行为不变）；
    - 非空值原样使用（相对路径按进程工作目录解析，不锚定项目根——该值本身就是外部指定）。
    """
    for env_name in _USER_CONFIG_ENV_NAMES:
        override = os.environ.get(env_name)
        if override is None:
            continue
        override = override.strip()
        return Path(override) if override else None
    return _USER_CONFIG_PATH


def load_settings() -> WorkstationSettings:
    settings = WorkstationSettings()
    _apply_file(settings, _read_json(_DEFAULT_CONFIG_PATH))
    user_path = _user_config_path()
    if user_path is not None:
        _apply_file(settings, _read_json(user_path))
    _apply_env(settings, dict(os.environ))
    return settings


def get_settings() -> WorkstationSettings:
    global _settings
    if _settings is None:
        _settings = load_settings()
    return _settings


def reset_settings_cache() -> None:
    """测试辅助：清空单例缓存。"""
    global _settings
    _settings = None
