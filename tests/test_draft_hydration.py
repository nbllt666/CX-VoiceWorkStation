"""草稿水合 / TTL 清扫接线 / 磁盘兜底测试（Task 12.5）。

覆盖：
- 启动水合：内存注册表清空后 `hydrate_drafts()` 从磁盘恢复（version 语义不变）
- `list_drafts` / `get_draft` 磁盘兜底（未水合也能读取）
- `sweep_expired_drafts_from_config` 按 TTL 清扫内存 + 磁盘
- 损坏 `draft.json` 被跳过（不拖垮注册表）
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

_PROJECT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_DIR not in sys.path:
    sys.path.insert(0, _PROJECT_DIR)

from workstation.music import draft_registry as dr  # noqa: E402

_SEED_SCORE = {
    "title": "水合测试歌",
    "bpm": 120,
    "melody": [
        {"pitch": "C4", "beats": 1.0, "lyric": "你"},
        {"pitch": "E4", "beats": 1.0, "lyric": "好"},
    ],
    "chords": [],
}

# 读路径 draft_id 白名单为 ^[0-9a-f]{32}$（与 create_draft 的 uuid4().hex 同口径），
# 合成夹具必须用该形状，否则会被读路径直接判定为"草稿不存在"。
_EXTERNAL_ID = "e" * 32
_GOOD_ID = "9" * 32
_BROKEN_ID = "b" * 32


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    dr._REGISTRY.clear()
    monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(tmp_path / "drafts"))
    yield
    dr._REGISTRY.clear()


def _write_foreign_draft(root: Path, draft_id: str, score: dict, version: int = 1) -> Path:
    """在磁盘写入一份「外部生成」的草稿（模拟重启前落盘）。"""
    draft_dir = root / draft_id
    draft_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "draft_id": draft_id,
        "score": score,
        "version": version,
        "updated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    path = draft_dir / "draft.json"
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


def test_hydrate_restores_version_semantics(tmp_path):
    """create → edit（version=1）→ 清空内存 → 水合后 version 保持，可继续编辑。"""
    created = dr.create_draft(_SEED_SCORE)
    draft_id = created["draft_id"]
    edited = dr.execute_command(
        draft_id,
        "add_note",
        {"draft_id": draft_id, "track": "melody", "pitch": "G4", "beats": 1.0, "lyric": "呀"},
    )
    assert edited["version"] == 1

    dr._REGISTRY.clear()
    assert dr._REGISTRY == {}
    assert dr.hydrate_drafts() == 1
    state = dr._REGISTRY[draft_id]
    assert state["version"] == 1
    assert state["undo_stack"] == []  # 重启清空
    listed = dr.list_drafts()
    assert [item["draft_id"] for item in listed] == [draft_id]
    assert dr.hydrate_drafts() == 0  # 幂等

    continued = dr.execute_command(
        draft_id,
        "add_note",
        {"draft_id": draft_id, "track": "melody", "pitch": "A4", "beats": 1.0},
    )
    assert continued["success"] is True
    assert continued["version"] == 2


def test_get_and_list_disk_fallback(tmp_path):
    """未水合时 `get_draft` / `list_drafts` 直接读磁盘（重启后立即可见）。"""
    root = tmp_path / "drafts"
    _write_foreign_draft(root, _EXTERNAL_ID, _SEED_SCORE, version=3)
    assert dr._REGISTRY == {}

    got = dr.get_draft(_EXTERNAL_ID)
    assert got["success"] is True
    assert got["version"] == 3
    assert got["snapshot"]["title"] == "水合测试歌"

    dr._REGISTRY.clear()
    listed = dr.list_drafts()
    assert any(item["draft_id"] == _EXTERNAL_ID and item["version"] == 3 for item in listed)


def test_sweep_expired_from_config(tmp_path, monkeypatch):
    """TTL 清扫接线：过期草稿从内存与磁盘同时移除。"""
    created = dr.create_draft(_SEED_SCORE)
    draft_id = created["draft_id"]
    dr._REGISTRY[draft_id]["updated_at"] = (
        datetime.now().astimezone() - timedelta(days=3)
    ).isoformat(timespec="seconds")
    monkeypatch.setattr(dr, "_ttl_days", lambda: 1)

    swept = dr.sweep_expired_drafts_from_config()
    assert swept == 1
    assert draft_id not in dr._REGISTRY
    assert not os.path.exists(dr._draft_file_path(draft_id))

    recent = dr.create_draft(_SEED_SCORE)
    assert dr.sweep_expired_drafts(0) == 0
    assert recent["draft_id"] in dr._REGISTRY


def test_hydrate_skips_corrupted_files(tmp_path):
    """损坏的 draft.json 被跳过，合法草稿照常水合。"""
    root = tmp_path / "drafts"
    broken_dir = root / _BROKEN_ID
    broken_dir.mkdir(parents=True)
    (broken_dir / "draft.json").write_text("{not json", encoding="utf-8")
    _write_foreign_draft(root, _GOOD_ID, _SEED_SCORE)

    loaded = dr.hydrate_drafts()
    assert loaded == 1
    assert _GOOD_ID in dr._REGISTRY
    assert _BROKEN_ID not in dr._REGISTRY
    missing = dr.get_draft(_BROKEN_ID)
    assert missing["success"] is False
    assert missing["error"]["code"] == "DRAFT_NOT_FOUND"
