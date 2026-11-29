"""
协议工具注册表测试（T2：共享工具注册表 / 18 工具 / 全量分发）

覆盖：
- 工具集合 = 18（core 6 + 扩展 12），core 定义与改造前快照逐字段一致
- GET /tools 按 settings.cxfc.tool_scope 过滤（默认 core 6；full 18）
- POST /call 全量分发（tool_scope=core 时仍可调用扩展工具）
- 未知工具 / 非法 arguments → success=false
- 扩展工具最小业务路径：draft 三工具 / MusicXML 导入 / MIDI 导出 /
  音频文件列表 / 波形 / 上传 / PROJECT_NOT_READY
"""
from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

import numpy as np
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.config import get_settings  # noqa: E402
from workstation.main import create_app  # noqa: E402
from workstation.music import draft_registry  # noqa: E402
from workstation.protocols import tool_registry  # noqa: E402

_EXPECTED_TOOL_NAMES = [
    "music_edit_score",
    "music_list_instruments",
    "music_validate_score",
    "music_sing",
    "music_get_task",
    "music_list_songs",
    "music_get_draft",
    "music_list_drafts",
    "music_delete_draft",
    "music_import_musicxml",
    "music_export",
    "music_list_audio_files",
    "music_waveform",
    "cover",
    "svc",
    "project_edit",
    "project_mixdown",
    "music_upload_audio",
]

_SNAPSHOT_PATH = Path(_PROJECT_DIR) / "tests" / "fixtures" / "cxfc_core_tools_snapshot.json"

_MINIMAL_MUSICXML = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>导入测试</work-title></work>
  <part-list><score-part id="P1"><part-name>Melody</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>1</duration><type>quarter</type>
        <lyric><text>你</text></lyric>
      </note>
    </measure>
  </part>
</score-partwise>
"""


def _valid_score() -> dict:
    """合法歌谱：2 音符共 2 拍 @120BPM。"""
    return {
        "title": "注册表测试歌",
        "bpm": 120,
        "melody": [
            {"pitch": "C4", "beats": 1.0, "lyric": "你"},
            {"pitch": "E4", "beats": 1.0, "lyric": "好"},
        ],
        "chords": [],
    }


@pytest.fixture(autouse=True)
def _isolate_drafts(tmp_path, monkeypatch):
    """每测试隔离：清空草稿内存注册表 + 落盘目录指向 tmp_path。"""
    draft_registry._REGISTRY.clear()
    monkeypatch.setattr(draft_registry, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    yield
    draft_registry._REGISTRY.clear()


@pytest_asyncio.fixture
async def client(tmp_path, monkeypatch):
    """隔离的 HTTP 测试客户端（songs/svc/input 目录落 tmp_path）。"""
    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.music, "singing_engine", "mock")
    monkeypatch.setattr(settings.music, "soundfont_path", "")
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.sovits_svc, "models_dir", str(tmp_path / "models"))
    monkeypatch.setattr(settings.audio_upload, "input_dir", str(tmp_path / "input"))
    monkeypatch.setattr(settings.cover_analysis, "training_data_dir", str(tmp_path / "training"))
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def _call(client: AsyncClient, tool: str, arguments: dict | None = None) -> dict:
    resp = await client.post("/call", json={"tool": tool, "arguments": arguments or {}})
    assert resp.status_code == 200
    return resp.json()


# ---------------------------------------------------------------------------
# 工具集合与旧快照一致
# ---------------------------------------------------------------------------


def test_tool_names_full_is_18():
    """工具集合 = 18，名称与顺序固定。"""
    tools = tool_registry.get_tool_definitions("full")
    assert [t["name"] for t in tools] == _EXPECTED_TOOL_NAMES
    assert len(tool_registry._TOOL_HANDLERS) == 18  # noqa: SLF001


def test_core_definitions_match_legacy_snapshot():
    """core 6 工具定义（含 description/parameters schema）与改造前快照逐字段一致。"""
    snapshot = json.loads(_SNAPSHOT_PATH.read_text(encoding="utf-8"))
    assert tool_registry.get_tool_definitions("core") == snapshot["tools"]
    assert tool_registry.get_skill_definitions() == snapshot["skills"]


def test_scope_unknown_falls_back_to_core():
    """未知 scope 按 core 处理（只影响发现面）。"""
    assert len(tool_registry.get_tool_definitions("unexpected")) == 6


def test_prompts_and_resources_counts():
    """3 prompts / 3 resources，名称与 URI 稳定。"""
    prompts = tool_registry.get_prompt_definitions()
    assert [p["name"] for p in prompts] == [
        "virtual-singer-compose",
        "compose-from-lyrics",
        "arrangement-suggestions",
    ]
    resources = tool_registry.get_resource_definitions()
    assert [r["uri"] for r in resources] == ["score://schema-v2", "draft://{id}", "audio://{category}"]


# ---------------------------------------------------------------------------
# GET /tools 发现面 + POST /call 全量分发
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tools_endpoint_default_core(client):
    """默认 tool_scope=core → /tools 返回 6 个核心工具。"""
    body = (await client.get("/tools")).json()
    assert [t["name"] for t in body["tools"]] == _EXPECTED_TOOL_NAMES[:6]


@pytest.mark.asyncio
async def test_tools_endpoint_full_scope(client, monkeypatch):
    """tool_scope=full → /tools 返回 18 个工具（发现面过滤生效）。"""
    monkeypatch.setattr(get_settings().cxfc, "tool_scope", "full")
    body = (await client.get("/tools")).json()
    assert [t["name"] for t in body["tools"]] == _EXPECTED_TOOL_NAMES


@pytest.mark.asyncio
async def test_call_dispatches_full_even_with_core_scope(client):
    """tool_scope=core 时 POST /call 仍可调用扩展工具（全量分发）。"""
    body = await _call(client, "music_list_drafts")
    assert body["success"] is True
    assert body["result"]["drafts"] == []


@pytest.mark.asyncio
async def test_unknown_tool_returns_failure(client):
    """未知工具 → success=false，错误含工具名与可用清单（HTTP 仍 200）。"""
    body = await _call(client, "music_dance", {"foo": 1})
    assert body["success"] is False
    assert "未知工具" in body["error"]
    assert "music_dance" in body["error"]
    assert "music_upload_audio" in body["error"]  # 可用清单含扩展工具


@pytest.mark.asyncio
async def test_call_tool_invalid_arguments_type():
    """arguments 非 JSON 对象 → success=false（直接调用注册表入口）。"""
    body = await tool_registry.call_tool("music_list_drafts", ["bad"])  # type: ignore[arg-type]
    assert body["success"] is False
    assert "JSON 对象" in body["error"]


# ---------------------------------------------------------------------------
# #22 music_edit_score 的 draft_id 位置口径（inputSchema 声明为准 = 顶层）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_edit_score_top_level_draft_id_per_schema(client):
    """按 inputSchema 声明把 draft_id 放**顶层** → 命令成功（args 内不再重复传）。"""
    created = await _call(client, "music_edit_score", {"command": "create_draft", "args": {}})
    assert created["success"] is True
    draft_id = created["result"]["draft_id"]

    body = await _call(
        client,
        "music_edit_score",
        {
            "draft_id": draft_id,
            "command": "add_note",
            "args": {"track": "melody", "pitch": "C4", "beats": 1.0, "lyric": "你"},
        },
    )
    assert body["success"] is True
    assert body["result"]["draft_id"] == draft_id
    assert body["result"]["snapshot"]["melody"][-1]["pitch"] == "C4"


@pytest.mark.asyncio
async def test_edit_score_create_draft_ignores_top_level_draft_id(client):
    """create_draft 时顶层 draft_id 被忽略（新建草稿，与 schema 描述一致）。"""
    body = await _call(
        client, "music_edit_score", {"draft_id": "ignored-id", "command": "create_draft", "args": {}}
    )
    assert body["success"] is True
    assert body["result"]["draft_id"] != "ignored-id"


@pytest.mark.asyncio
async def test_edit_score_conflicting_draft_id_places_returns_readable_error(client):
    """两处 draft_id 冲突 → COMMAND_ARGS_INVALID，明确指出两处位置且不执行命令。"""
    created = await _call(client, "music_edit_score", {"command": "create_draft", "args": {}})
    draft_id = created["result"]["draft_id"]

    body = await _call(
        client,
        "music_edit_score",
        {"draft_id": draft_id, "command": "get_draft", "args": {"draft_id": "another-id"}},
    )
    assert body["success"] is False
    error = body["error"]
    assert error["code"] == "COMMAND_ARGS_INVALID"
    assert "位置冲突" in error["message"]
    assert error["details"]["conflict"] == {"top_level": draft_id, "args": "another-id"}


@pytest.mark.asyncio
async def test_edit_score_contract_style_args_draft_id_still_accepted(client):
    """契约式（args.draft_id）传参保持兼容（冻结契约 args_<command>.required）。"""
    created = await _call(client, "music_edit_score", {"command": "create_draft", "args": {}})
    draft_id = created["result"]["draft_id"]

    body = await _call(
        client,
        "music_edit_score",
        {"command": "get_draft", "args": {"draft_id": draft_id}},
    )
    assert body["success"] is True
    assert body["result"]["draft_id"] == draft_id
    assert body["result"]["snapshot"]["title"] == "未命名"


# ---------------------------------------------------------------------------
# #23 call_tool 入口 inputSchema 最小校验
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_call_tool_missing_required_returns_tool_args_invalid():
    """缺必填 → TOOL_ARGS_INVALID（结构化错误，不执行 handler）。"""
    body = await tool_registry.call_tool("music_get_task", {})
    assert body["success"] is False
    error = body["error"]
    assert error["code"] == "TOOL_ARGS_INVALID"
    assert error["details"]["errors"][0]["validator"] == "required"
    assert "task_id" in error["message"]


@pytest.mark.asyncio
async def test_call_tool_wrong_type_returns_tool_args_invalid():
    """类型错 → TOOL_ARGS_INVALID。"""
    body = await tool_registry.call_tool("music_get_task", {"task_id": 42})
    assert body["success"] is False
    error = body["error"]
    assert error["code"] == "TOOL_ARGS_INVALID"
    assert error["details"]["errors"][0]["path"] == "task_id"
    assert error["details"]["errors"][0]["validator"] == "type"


@pytest.mark.asyncio
async def test_call_tool_valid_args_pass_through():
    """合法参数 → 正常进入 handler（music_list_drafts 空表）。"""
    body = await tool_registry.call_tool("music_list_drafts", {})
    assert body["success"] is True
    assert body["result"]["drafts"] == []


@pytest.mark.asyncio
async def test_call_tool_invalid_args_do_not_execute_handler(client):
    """参数非法时 handler 不执行（无草稿被创建）。"""
    body = await _call(client, "music_edit_score", {"command": 123, "args": {}})
    assert body["success"] is False
    assert body["error"]["code"] == "TOOL_ARGS_INVALID"
    listed = await _call(client, "music_list_drafts")
    assert listed["result"]["drafts"] == []


@pytest.mark.asyncio
async def test_unknown_tool_is_not_server_error(client):
    """未知工具仍是 HTTP 200 + success=false（不升级为 500）。"""
    resp = await client.post("/call", json={"tool": "music_dance", "arguments": {}})
    assert resp.status_code == 200
    assert resp.json()["success"] is False


# ---------------------------------------------------------------------------
# 扩展工具最小业务路径
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_draft_tools_flow(client):
    """create_draft（core 工具）→ music_get_draft / music_list_drafts / music_delete_draft。"""
    created = await _call(client, "music_edit_score", {"command": "create_draft", "args": {"score": _valid_score()}})
    assert created["success"] is True
    draft_id = created["result"]["draft_id"]

    got = await _call(client, "music_get_draft", {"draft_id": draft_id})
    assert got["success"] is True
    assert got["result"]["snapshot"]["title"] == "注册表测试歌"

    listed = await _call(client, "music_list_drafts")
    assert any(item["draft_id"] == draft_id for item in listed["result"]["drafts"])

    deleted = await _call(client, "music_delete_draft", {"draft_id": draft_id})
    assert deleted["success"] is True
    assert deleted["result"]["deleted"] is True

    assert (await _call(client, "music_get_draft", {"draft_id": draft_id}))["success"] is False


@pytest.mark.asyncio
async def test_import_musicxml(client):
    """MusicXML 文本 → 歌谱 JSON + 校验结果。"""
    body = await _call(client, "music_import_musicxml", {"xml": _MINIMAL_MUSICXML})
    assert body["success"] is True
    result = body["result"]
    assert result["valid"] is True
    assert result["score"]["melody"][0]["pitch"] == "C4"
    assert result["score"]["title"] == "导入测试"


@pytest.mark.asyncio
async def test_export_midi_base64(client):
    """music_export(format=midi) → music21 生成的 MIDI（base64，MThd 头）。"""
    body = await _call(client, "music_export", {"format": "midi", "score": _valid_score()})
    assert body["success"] is True
    result = body["result"]
    assert result["format"] == "midi"
    assert result["encoding"] == "base64"
    raw = base64.b64decode(result["data"])
    assert raw[:4] == b"MThd"


@pytest.mark.asyncio
async def test_export_wav_without_song_is_readable_error(client):
    """format=wav 缺 song_id → 结构化可读错误。"""
    body = await _call(client, "music_export", {"format": "wav"})
    assert body["success"] is False
    assert "song_id" in body["error"]["message"]


@pytest.mark.asyncio
async def test_list_audio_files_and_waveform(client, tmp_path):
    """music_list_audio_files / music_waveform 复用受控目录逻辑。"""
    import soundfile as sf

    songs_dir = Path(get_settings().music.songs_dir)
    song_dir = songs_dir / "song-1"
    song_dir.mkdir(parents=True)
    wav_path = song_dir / "final.wav"
    sf.write(str(wav_path), np.zeros(8000, dtype="float32"), 8000)

    listed = await _call(client, "music_list_audio_files", {"category": "songs"})
    assert listed["success"] is True
    files = listed["result"]["files"]
    assert [f["name"] for f in files] == ["song-1/final.wav"]
    assert files[0]["size"] > 0
    assert files[0]["url"] == "/api/audio-files/songs/song-1/final.wav"

    waveform = await _call(
        client, "music_waveform", {"category": "songs", "filename": "song-1/final.wav", "points": 256}
    )
    assert waveform["success"] is True
    result = waveform["result"]
    assert result["sample_rate"] == 8000
    assert result["points"] == 256
    assert len(result["peaks"]) <= 256

    missing = await _call(client, "music_waveform", {"category": "songs", "filename": "nope.wav"})
    assert missing["success"] is False
    assert "不存在" in missing["error"]


@pytest.mark.asyncio
async def test_waveform_blocks_path_traversal(client):
    """类别目录外的相对路径（../）被拒绝。"""
    body = await _call(client, "music_waveform", {"category": "songs", "filename": "../secret.wav"})
    assert body["success"] is False
    assert "越出" in body["error"]


def test_upload_extensions_single_source_of_truth():
    """13#4：上传扩展名白名单必须直接引用 services/uploads 的集合对象。

    用**身份断言**（``is``）而不是等值断言：等值断言对「复制一份字面量」无能为力
    （副本值相同照样通过），这正是本次收敛要防的回退。
    """
    from workstation.api import audio_uploads
    from workstation.services import uploads

    # 协议层与 REST 上传端点共用同一个 frozenset 对象，无第二份字面量
    assert tool_registry._UPLOAD_EXTENSIONS is uploads.DECODABLE_AUDIO_SUFFIXES  # noqa: SLF001
    assert audio_uploads._ALLOWED_EXTENSIONS is uploads.DECODABLE_AUDIO_SUFFIXES  # noqa: SLF001
    # 集合语义：可解码子集，且是全部可接收格式的子集（不得比工程导入更宽）
    assert tool_registry._UPLOAD_EXTENSIONS <= uploads.SUPPORTED_AUDIO_SUFFIXES  # noqa: SLF001
    assert tool_registry._UPLOAD_EXTENSIONS == {".wav", ".mp3", ".flac", ".ogg", ".m4a"}  # noqa: SLF001


def test_audio_catalog_parity_with_api_layer(tmp_path, monkeypatch):
    """13#5：协议层自持的音频目录/列表口径必须与 api.protocol_status 一致。

    协议层（workstation/protocols/tool_registry.py）不再导入 api 层，故另持一份
    「类别 → 目录」映射与扫描实现；本用例逐类别、逐文件比对两处输出，防两处漂移。
    """
    from workstation.api import protocol_status
    from workstation.services import duet_pipeline

    settings = get_settings()
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc"))
    monkeypatch.setattr(settings.projects, "data_dir", str(tmp_path / "projects"))
    # 两处读取 DUET_DIR 的方式不同：protocol_status 是模块级导入快照，协议层按调用时读取
    monkeypatch.setattr(duet_pipeline, "DUET_DIR", tmp_path / "duet")
    monkeypatch.setattr(protocol_status, "DUET_DIR", tmp_path / "duet")

    song_dir = tmp_path / "songs" / "song-1"
    song_dir.mkdir(parents=True)
    (song_dir / "final.wav").write_bytes(b"RIFF" + b"\x00" * 64)
    (song_dir / "notes.txt").write_text("ignored", encoding="utf-8")

    assert tool_registry._audio_category_dirs() == protocol_status.audio_category_dirs()  # noqa: SLF001
    assert tool_registry._list_audio_files("songs") == protocol_status.list_audio_files("songs")  # noqa: SLF001
    assert tool_registry._list_audio_files() == protocol_status.list_audio_files()  # noqa: SLF001


@pytest.mark.asyncio
async def test_upload_audio_base64(client):
    """music_upload_audio：base64 + 白名单扩展写盘（UUID 命名）。"""
    settings = get_settings()
    payload = b"RIFF" + b"\x00" * 64
    body = await _call(
        client,
        "music_upload_audio",
        {"filename": "voice.wav", "data": base64.b64encode(payload).decode("ascii")},
    )
    assert body["success"] is True
    result = body["result"]
    assert result["filename"].endswith(".wav")
    assert result["size"] == len(payload)
    assert Path(result["audio_path"]).is_file()
    assert Path(result["audio_path"]).parent == Path(settings.audio_upload.input_dir).resolve()

    bad_ext = await _call(
        client, "music_upload_audio", {"filename": "x.exe", "data": base64.b64encode(b"x").decode("ascii")}
    )
    assert bad_ext["success"] is False
    assert "不支持" in bad_ext["error"]["message"]


@pytest.mark.asyncio
async def test_svc_list_models_and_project_tools(client):
    """svc(list_models) 复用 _scan_models；project_edit 已接入工程存储。"""
    body = await _call(client, "svc", {"action": "list_models"})
    assert body["success"] is True
    assert body["result"]["models"] == []

    created = await _call(
        client,
        "project_edit",
        {"project_id": "new", "operation": "create", "payload": {"title": "工具面工程"}},
    )
    assert created["success"] is True
    project_id = created["result"]["id"]

    got = await _call(
        client, "project_edit", {"project_id": project_id, "operation": "get"}
    )
    assert got["success"] is True
    assert got["result"]["title"] == "工具面工程"

    listed = await _call(client, "project_edit", {"project_id": "new", "operation": "list"})
    assert listed["success"] is True
    assert any(item["id"] == project_id for item in listed["result"])

    deleted = await _call(
        client, "project_edit", {"project_id": project_id, "operation": "delete"}
    )
    assert deleted["success"] is True


@pytest.mark.asyncio
async def test_cover_model_profiles(client):
    """cover(model_profiles) 返回画像列表（无训练数据为空列表）。"""
    body = await _call(client, "cover", {"action": "model_profiles"})
    assert body["success"] is True
    assert body["result"]["profiles"] == []

    bad = await _call(client, "cover", {"action": "unknown"})
    assert bad["success"] is False
    # action 枚举由 inputSchema 声明，入口最小校验先行拦截（不执行 handler）
    assert bad["error"]["code"] == "TOOL_ARGS_INVALID"
    assert bad["error"]["details"]["errors"][0]["validator"] == "enum"
