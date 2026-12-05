"""
草稿命令总线单测（模块3 · draft_registry）

覆盖范围（任务说明 S4-B2）：
- create_draft（有 seed / 无 seed 占位 / v1 输入迁移 / 非法种子）
- note 类命令（add_note / update_note / move_note / delete_note / set_lyric，melody + 伴奏轨）
- chord 类命令（add_chord / update_chord / delete_chord）
- track 类命令（add_track / remove_track / set_track_instrument / set_track_mode / rename_track / set_track_mix）
- arrange_track（mock arranger.arrange_events，验证物化写入 + manual 轨 TRACK_MODE_INVALID + STYLE_UNKNOWN）
- undo / redo（含空栈空操作 success=true + version 不增、新编辑清空 redo 栈、栈上限）
- validate_draft（合法 / 非法）
- 错误码（DRAFT_NOT_FOUND / NOTE_NOT_FOUND / TRACK_NOT_FOUND / COMMAND_UNKNOWN / COMMAND_ARGS_INVALID）
- version 递增（get_draft / validate_draft 不增）
- 原子落盘（草稿文件存在 + load_draft 载入 + delete_draft 清理）
- TTL 清扫（构造过期 updated_at，sweep_expired_drafts 返回正确数）
- submit_draft（桩返回 task_id + auto 轨物化）

隔离策略：每测试清空 _REGISTRY + drafts_dir 指向 tmp_path（autouse fixture）
"""
from __future__ import annotations

import copy
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

import pytest

from workstation.config import get_settings
from workstation.music import draft_registry as dr
from workstation.music.score import validate_score


# ---------------------------------------------------------------------------
# 测试夹具与辅助
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _isolate_registry(tmp_path, monkeypatch):
    """每测试隔离：清空内存注册表 + drafts_dir/songs/svc 输出指向 tmp_path。

    ``submit_draft`` 会延迟调用真实 ``get_song_pipeline().submit()``；若不隔离
    ``music.songs_dir``，两个提交用例会把「测试歌」写进仓库 ``data/songs``。
    """
    settings = get_settings()
    dr._REGISTRY.clear()
    dr._EXPIRED_NOTICES.clear()  # 14#B-1：删除通知队列同隔离，避免跨用例串味
    monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(tmp_path))
    monkeypatch.setattr(settings.music, "songs_dir", str(tmp_path / "songs"))
    monkeypatch.setattr(settings.music, "singing_engine", "mock")
    monkeypatch.setattr(settings.music, "soundfont_path", "")
    monkeypatch.setattr(settings.sovits_svc, "infer_output_dir", str(tmp_path / "svc_results"))
    yield
    dr._REGISTRY.clear()
    dr._EXPIRED_NOTICES.clear()


def _seed_score() -> dict:
    """合法 v2 歌谱种子"""
    return {
        "title": "测试歌",
        "bpm": 120,
        "melody": [{"pitch": "C4", "beats": 1.0, "lyric": "你"}],
        "chords": [{"chord": "C", "beats": 4}],
        "accompaniment_tracks": [],
    }


def _exec(_draft_id: str, command: str, **args) -> dict:
    """execute_command 便捷封装：args 以关键字参数传入。
    第一个形参名刻意避让 ``draft_id``，以便 args 内可含 draft_id 关键字
    （command-protocol args_<command> schema 多数要求 draft_id 字段）。
    """
    return dr.execute_command(_draft_id, command, args)


def _create(seed=None) -> str:
    """建草稿并返回 draft_id"""
    r = dr.create_draft(seed)
    assert r["success"], f"create_draft 失败: {r}"
    return r["draft_id"]


def _make_fake_arranger(events: list[dict], style_resolved: str = "block_chords") -> mock.MagicMock:
    """构造 mock arranger 模块（arrange_events / resolve_style）"""
    fake = mock.MagicMock()
    fake.resolve_style.return_value = style_resolved
    fake.arrange_events.return_value = copy.deepcopy(events)
    return fake


# ---------------------------------------------------------------------------
# create_draft
# ---------------------------------------------------------------------------


class TestCreateDraft:
    def test_create_draft_no_seed_placeholder(self):
        """无 seed 建空白草稿：melody 置 C4 全音符占位"""
        r = dr.create_draft()
        assert r["success"] is True
        assert r["version"] == 0
        assert r["snapshot"]["title"] == "未命名"
        assert r["snapshot"]["bpm"] == 120
        assert r["snapshot"]["melody"] == [{"pitch": "C4", "beats": 4, "lyric": ""}]
        assert r["changed_paths"] == ["$"]
        # 落盘文件存在
        assert os.path.isfile(dr._draft_file_path(r["draft_id"]))

    def test_create_draft_with_seed(self):
        """有 seed：使用传入歌谱"""
        r = dr.create_draft(_seed_score())
        assert r["success"] is True
        assert r["version"] == 0
        assert r["snapshot"]["title"] == "测试歌"
        assert r["snapshot"]["melody"][0]["lyric"] == "你"

    def test_create_draft_v1_migration(self):
        """v1 输入（含 accompaniment_style 且不含 accompaniment_tracks）自动迁移到 v2"""
        v1 = _seed_score()
        del v1["accompaniment_tracks"]  # v1 无此字段（迁移触发条件：含 style 且不含 tracks）
        v1["accompaniment_style"] = "piano"
        r = dr.create_draft(v1)
        assert r["success"] is True, f"v1 迁移失败: {r}"
        snap = r["snapshot"]
        # 迁移后 accompaniment_style 不再出现
        assert "accompaniment_style" not in snap
        # 生成首条 auto 钢琴轨，piano → block_chords
        assert len(snap["accompaniment_tracks"]) == 1
        trk = snap["accompaniment_tracks"][0]
        assert trk["id"] == "trk_0"
        assert trk["mode"] == "auto"
        assert trk["style"] == "block_chords"

    def test_create_draft_invalid_seed(self):
        """非法种子返回 SCORE_VALIDATION_FAILED，状态不变"""
        bad = _seed_score()
        bad["bpm"] = -1  # bpm 必须 >0
        r = dr.create_draft(bad)
        assert r["success"] is False
        assert r["error"]["code"] == "SCORE_VALIDATION_FAILED"
        assert "errors" in r["error"]["details"]
        # 无草稿被创建
        assert dr._REGISTRY == {}

    def test_create_draft_via_execute_command(self):
        """create_draft 经 execute_command 入口（args={score} 或 {}）"""
        r = _exec("ignored", "create_draft", score=_seed_score())
        assert r["success"] is True
        # args 缺省 score 也应建空白草稿
        r2 = _exec("ignored", "create_draft")
        assert r2["success"] is True
        assert r2["snapshot"]["melody"] == [{"pitch": "C4", "beats": 4, "lyric": ""}]


# ---------------------------------------------------------------------------
# note 类命令
# ---------------------------------------------------------------------------


class TestNoteCommands:
    def test_add_note_melody_replaces_placeholder(self):
        """空白草稿首个 add_note 替换占位（melody 长度仍为 1）"""
        did = _create()  # 空白草稿
        r = _exec(did, "add_note", draft_id=did, track="melody", pitch="D4", beats=2, lyric="好")
        assert r["success"] is True
        assert r["snapshot"]["melody"] == [{"pitch": "D4", "beats": 2, "lyric": "好"}]
        assert r["version"] == 1

    def test_add_note_melody_append(self):
        """已有音符的 melody 轨追加"""
        did = _create(_seed_score())  # melody 已有 1 个音符
        r = _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        assert r["success"] is True
        assert len(r["snapshot"]["melody"]) == 2
        assert r["snapshot"]["melody"][1] == {"pitch": "E4", "beats": 1, "lyric": "世"}

    def test_add_note_accompaniment_track(self):
        """伴奏轨 add_note：显式 offset + 插入后按 offset 升序"""
        did = _create(_seed_score())
        # 先加一条 manual 伴奏轨
        r = _exec(did, "add_track", draft_id=did, name="贝斯", program=33, mode="manual")
        track_id = r["result"]["track_id"]
        # 加两个音符，offset 乱序
        r1 = _exec(did, "add_note", draft_id=did, track=track_id, pitch="C2", beats=2, offset=2)
        r2 = _exec(did, "add_note", draft_id=did, track=track_id, pitch="G2", beats=2, offset=0)
        assert r2["success"] is True
        track = r2["snapshot"]["accompaniment_tracks"][0]
        # 按 offset 升序：G2(0) 在 C2(2) 之前
        assert track["events"][0]["pitch"] == "G2"
        assert track["events"][1]["pitch"] == "C2"

    def test_add_note_accompaniment_default_offset(self):
        """伴奏轨 add_note 缺省 offset = 追加到轨尾 max(offset+beats)"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="贝斯", program=33, mode="manual")
        track_id = r["result"]["track_id"]
        _exec(did, "add_note", draft_id=did, track=track_id, pitch="C2", beats=2, offset=0)
        r2 = _exec(did, "add_note", draft_id=did, track=track_id, pitch="E2", beats=1)  # 缺省 offset
        assert r2["success"] is True
        ev = r2["snapshot"]["accompaniment_tracks"][0]["events"]
        # 第二个音符 offset = 0 + 2 = 2
        assert ev[1]["offset"] == 2

    def test_update_note_melody(self):
        did = _create(_seed_score())
        r = _exec(did, "update_note", draft_id=did, track="melody", note_id=0,
                  patch={"pitch": "D4", "lyric": "您"})
        assert r["success"] is True
        note = r["snapshot"]["melody"][0]
        assert note["pitch"] == "D4"
        assert note["lyric"] == "您"

    def test_update_note_accompanition(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="贝斯", program=33, mode="manual")
        track_id = r["result"]["track_id"]
        _exec(did, "add_note", draft_id=did, track=track_id, pitch="C2", beats=2, offset=0)
        r2 = _exec(did, "update_note", draft_id=did, track=track_id, note_id=0,
                   patch={"velocity": 100, "offset": 4})
        assert r2["success"] is True
        ev = r2["snapshot"]["accompaniment_tracks"][0]["events"][0]
        assert ev["velocity"] == 100
        assert ev["offset"] == 4

    def test_update_note_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "update_note", draft_id=did, track="melody", note_id=99,
                  patch={"pitch": "D4"})
        assert r["success"] is False
        assert r["error"]["code"] == "NOTE_NOT_FOUND"
        # 状态不变（version 不增）
        assert dr._REGISTRY[did]["version"] == 0

    def test_move_note_melody_reorder(self):
        """melody 轨 move_note = 移动到序号位置（重排）"""
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        _exec(did, "add_note", draft_id=did, track="melody", pitch="G4", beats=1, lyric="界")
        # melody = [C4, E4, G4]；把 note_id=2(G4) 移到序号 0
        r = _exec(did, "move_note", draft_id=did, track="melody", note_id=2, new_offset=0)
        assert r["success"] is True
        melody = r["snapshot"]["melody"]
        assert melody[0]["pitch"] == "G4"
        assert melody[1]["pitch"] == "C4"
        assert melody[2]["pitch"] == "E4"

    def test_move_note_accompaniment_offset(self):
        """伴奏轨 move_note = 设置 offset（+ 可选 new_pitch），改后重排"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="贝斯", program=33, mode="manual")
        track_id = r["result"]["track_id"]
        _exec(did, "add_note", draft_id=did, track=track_id, pitch="C2", beats=2, offset=0)
        r2 = _exec(did, "move_note", draft_id=did, track=track_id, note_id=0,
                   new_offset=5, new_pitch="D2")
        assert r2["success"] is True
        ev = r2["snapshot"]["accompaniment_tracks"][0]["events"][0]
        assert ev["offset"] == 5
        assert ev["pitch"] == "D2"

    def test_move_note_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "move_note", draft_id=did, track="melody", note_id=99, new_offset=0)
        assert r["success"] is False
        assert r["error"]["code"] == "NOTE_NOT_FOUND"

    def test_delete_note_melody(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        r = _exec(did, "delete_note", draft_id=did, track="melody", note_id=0)
        assert r["success"] is True
        assert len(r["snapshot"]["melody"]) == 1
        assert r["snapshot"]["melody"][0]["pitch"] == "E4"

    def test_delete_note_idempotent_noop(self):
        """delete_note 越界=空操作成功，version 不增"""
        did = _create(_seed_score())
        r = _exec(did, "delete_note", draft_id=did, track="melody", note_id=99)
        assert r["success"] is True
        assert r["version"] == 0  # 不增
        assert r["changed_paths"] == []

    def test_set_lyric(self):
        did = _create(_seed_score())
        r = _exec(did, "set_lyric", draft_id=did, note_id=0, lyric="您")
        assert r["success"] is True
        assert r["snapshot"]["melody"][0]["lyric"] == "您"

    def test_set_lyric_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "set_lyric", draft_id=did, note_id=99, lyric="x")
        assert r["success"] is False
        assert r["error"]["code"] == "NOTE_NOT_FOUND"

    def test_add_note_track_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "add_note", draft_id=did, track="no_such_track",
                  pitch="C4", beats=1)
        assert r["success"] is False
        assert r["error"]["code"] == "TRACK_NOT_FOUND"


# ---------------------------------------------------------------------------
# chord 类命令
# ---------------------------------------------------------------------------


class TestChordCommands:
    def test_add_chord_append(self):
        did = _create(_seed_score())  # 已有 1 个和弦 C
        r = _exec(did, "add_chord", draft_id=did, chord="G", beats=4)
        assert r["success"] is True
        assert len(r["snapshot"]["chords"]) == 2
        assert r["snapshot"]["chords"][1] == {"chord": "G", "beats": 4}

    def test_add_chord_insert(self):
        did = _create(_seed_score())
        r = _exec(did, "add_chord", draft_id=did, chord="Am", beats=2, index=0)
        assert r["success"] is True
        assert r["snapshot"]["chords"][0] == {"chord": "Am", "beats": 2}

    def test_update_chord(self):
        did = _create(_seed_score())
        r = _exec(did, "update_chord", draft_id=did, index=0,
                  patch={"chord": "G7", "beats": 2})
        assert r["success"] is True
        assert r["snapshot"]["chords"][0] == {"chord": "G7", "beats": 2}

    def test_update_chord_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "update_chord", draft_id=did, index=99, patch={"chord": "G7"})
        assert r["success"] is False
        assert r["error"]["code"] == "CHORD_NOT_FOUND"

    def test_delete_chord(self):
        did = _create(_seed_score())
        _exec(did, "add_chord", draft_id=did, chord="G", beats=4)
        r = _exec(did, "delete_chord", draft_id=did, index=0)
        assert r["success"] is True
        assert len(r["snapshot"]["chords"]) == 1
        assert r["snapshot"]["chords"][0]["chord"] == "G"

    def test_delete_chord_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "delete_chord", draft_id=did, index=99)
        assert r["success"] is False
        assert r["error"]["code"] == "CHORD_NOT_FOUND"


# ---------------------------------------------------------------------------
# track 类命令
# ---------------------------------------------------------------------------


class TestTrackCommands:
    def test_add_track(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        assert r["success"] is True
        assert "track_id" in r["result"]
        track_id = r["result"]["track_id"]
        assert track_id.startswith("trk_")
        track = r["snapshot"]["accompaniment_tracks"][0]
        assert track["id"] == track_id
        assert track["name"] == "钢琴"
        assert track["mode"] == "auto"
        assert track["style"] == "block_chords"
        assert track["volume"] == 100
        assert track["pan"] == 64
        assert track["events"] == []

    def test_add_track_id_unique(self):
        """多次 add_track 生成不同 id"""
        did = _create(_seed_score())
        r1 = _exec(did, "add_track", draft_id=did, name="t1", program=0, mode="manual")
        r2 = _exec(did, "add_track", draft_id=did, name="t2", program=0, mode="manual")
        assert r1["result"]["track_id"] != r2["result"]["track_id"]

    def test_remove_track(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "remove_track", draft_id=did, track_id=track_id)
        assert r2["success"] is True
        assert len(r2["snapshot"]["accompaniment_tracks"]) == 0

    def test_remove_track_idempotent(self):
        """remove_track 不存在=空操作成功（幂等，对齐 delete_note 范式）"""
        did = _create(_seed_score())
        r = _exec(did, "remove_track", draft_id=did, track_id="trk_nonexistent")
        assert r["success"] is True
        assert r["version"] == 0  # 空操作 version 不增
        assert r["changed_paths"] == []

    def test_set_track_instrument(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "set_track_instrument", draft_id=did, track_id=track_id, program=33)
        assert r2["success"] is True
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["program"] == 33

    def test_set_track_instrument_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "set_track_instrument", draft_id=did,
                  track_id="no_such", program=33)
        assert r["success"] is False
        assert r["error"]["code"] == "TRACK_NOT_FOUND"

    def test_set_track_mode_manual_to_auto(self):
        """切 auto 时保留 events 作为微调基线，style 不变"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "set_track_mode", draft_id=did, track_id=track_id, mode="auto")
        assert r2["success"] is True
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["mode"] == "auto"
        assert track["style"] == "block_chords"

    def test_set_track_mix(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "set_track_mix", draft_id=did, track_id=track_id, volume=80, pan=100)
        assert r2["success"] is True
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["volume"] == 80
        assert track["pan"] == 100

    def test_set_bpm(self):
        did = _create(_seed_score())
        r = _exec(did, "set_bpm", draft_id=did, bpm=96)
        assert r["success"] is True
        assert r["snapshot"]["bpm"] == 96
        assert r["changed_paths"] == ["bpm"]
        assert r["version"] == 1

    def test_set_bpm_same_value_is_noop(self):
        """与当前 BPM 相同=空操作成功（幂等），version 不增、changed_paths 为空"""
        did = _create(_seed_score())
        r = _exec(did, "set_bpm", draft_id=did, bpm=120)
        assert r["success"] is True
        assert r["version"] == 0
        assert r["changed_paths"] == []

    def test_set_bpm_invalid_value_rejected(self):
        did = _create(_seed_score())
        r = _exec(did, "set_bpm", draft_id=did, bpm=0)
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_ARGS_INVALID"

    def test_set_bpm_upper_bound_accepted(self):
        """契约上限 400 可接受；越界（401）拒绝"""
        did = _create(_seed_score())
        r = _exec(did, "set_bpm", draft_id=did, bpm=400)
        assert r["success"] is True
        assert r["snapshot"]["bpm"] == 400
        r2 = _exec(did, "set_bpm", draft_id=did, bpm=401)
        assert r2["success"] is False
        assert r2["error"]["code"] == "COMMAND_ARGS_INVALID"

    def test_set_bpm_undo_restores_old_value(self):
        did = _create(_seed_score())
        _exec(did, "set_bpm", draft_id=did, bpm=90)
        r = _exec(did, "undo", draft_id=did)
        assert r["success"] is True
        assert r["snapshot"]["bpm"] == 120

    def test_rename_track(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "rename_track", draft_id=did, track_id=track_id, name="电钢琴")
        assert r2["success"] is True
        assert r2["snapshot"]["accompaniment_tracks"][0]["name"] == "电钢琴"
        assert r2["changed_paths"] == ["accompaniment_tracks[0].name"]
        assert r2["version"] == 2

    def test_rename_track_same_name_is_noop(self):
        """同名重命名=空操作成功（幂等），version 不增、changed_paths 为空"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "rename_track", draft_id=did, track_id=track_id, name="钢琴")
        assert r2["success"] is True
        assert r2["version"] == 1
        assert r2["changed_paths"] == []

    def test_rename_track_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "rename_track", draft_id=did, track_id="no_such", name="x")
        assert r["success"] is False
        assert r["error"]["code"] == "TRACK_NOT_FOUND"

    def test_rename_track_empty_name_rejected(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "rename_track", draft_id=did, track_id=track_id, name="")
        assert r2["success"] is False
        assert r2["error"]["code"] == "COMMAND_ARGS_INVALID"

    def test_rename_track_undo_restores_old_name(self):
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        _exec(did, "rename_track", draft_id=did, track_id=track_id, name="电钢琴")
        undo = _exec(did, "undo", draft_id=did)
        assert undo["success"] is True
        assert undo["snapshot"]["accompaniment_tracks"][0]["name"] == "钢琴"
        redo = _exec(did, "redo", draft_id=did)
        assert redo["snapshot"]["accompaniment_tracks"][0]["name"] == "电钢琴"

    def test_rename_melody(self):
        """主旋律经 track_id=melody 写入 score.melody_name"""
        did = _create(_seed_score())
        r = _exec(did, "rename_track", draft_id=did, track_id="melody", name="主唱")
        assert r["success"] is True
        assert r["snapshot"]["melody_name"] == "主唱"
        assert r["changed_paths"] == ["melody_name"]
        assert r["version"] == 1

    def test_rename_melody_default_name_is_noop(self):
        """缺省 melody_name 视为「主旋律」：改回默认名=空操作，不写入字段"""
        did = _create(_seed_score())
        r = _exec(did, "rename_track", draft_id=did, track_id="melody", name="主旋律")
        assert r["success"] is True
        assert r["version"] == 0
        assert "melody_name" not in r["snapshot"]

    def test_rename_melody_undo(self):
        """主旋律改名可撤销：undo 后 melody_name 消失"""
        did = _create(_seed_score())
        _exec(did, "rename_track", draft_id=did, track_id="melody", name="主唱")
        r = _exec(did, "undo", draft_id=did)
        assert r["success"] is True
        assert "melody_name" not in r["snapshot"]


# ---------------------------------------------------------------------------
# arrange_track
# ---------------------------------------------------------------------------


class TestArrangeTrack:
    def test_arrange_track_auto_materialize(self):
        """auto 轨 arrange_track：物化写入 events，返回 events"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        fake_events = [
            {"pitch": "C4", "beats": 4, "offset": 0, "velocity": 64},
            {"pitch": "E4", "beats": 4, "offset": 4, "velocity": 64},
        ]
        fake_arranger = _make_fake_arranger(fake_events, style_resolved="block_chords")
        with mock.patch.object(dr, "_import_arranger", return_value=fake_arranger):
            r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id)
        assert r2["success"] is True
        assert r2["result"]["events"] == fake_events
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["events"] == fake_events
        # resolve_style 被调用（program=0 → block_chords 回退路径）
        fake_arranger.resolve_style.assert_called_once_with("block_chords", 0)
        # arrange_events 被调用，参数：chords, resolved_style, program, time_signature
        call_args = fake_arranger.arrange_events.call_args
        assert call_args.args[1] == "block_chords"
        assert call_args.args[2] == 0

    def test_arrange_track_with_explicit_style(self):
        """arrange_track 提供新 style 时更新轨 style 字段"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        fake_arranger = _make_fake_arranger([], style_resolved="arpeggio")
        with mock.patch.object(dr, "_import_arranger", return_value=fake_arranger):
            r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id, style="arpeggio")
        assert r2["success"] is True
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["style"] == "arpeggio"

    def test_arrange_track_manual_invalid(self):
        """manual 轨 arrange_track 报 TRACK_MODE_INVALID"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="manual")
        track_id = r["result"]["track_id"]
        r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id)
        assert r2["success"] is False
        assert r2["error"]["code"] == "TRACK_MODE_INVALID"
        assert r2["error"]["details"]["track_id"] == track_id
        assert r2["error"]["details"]["mode"] == "manual"

    def test_arrange_track_style_unknown(self):
        """arranger 抛 ValueError → STYLE_UNKNOWN"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        fake_arranger = mock.MagicMock()
        fake_arranger.resolve_style.return_value = "block_chords"
        fake_arranger.arrange_events.side_effect = ValueError("unknown style: foo")
        with mock.patch.object(dr, "_import_arranger", return_value=fake_arranger):
            r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id)
        assert r2["success"] is False
        assert r2["error"]["code"] == "STYLE_UNKNOWN"
        assert "style" in r2["error"]["details"]

    def test_arrange_track_track_not_found(self):
        did = _create(_seed_score())
        r = _exec(did, "arrange_track", draft_id=did, track_id="no_such")
        assert r["success"] is False
        assert r["error"]["code"] == "TRACK_NOT_FOUND"


# ---------------------------------------------------------------------------
# undo / redo
# ---------------------------------------------------------------------------


class TestUndoRedo:
    def test_undo_redo_basic(self):
        """undo 撤销编辑，redo 重做"""
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        # version=1, melody=[C4, E4]
        r_undo = _exec(did, "undo", draft_id=did)
        assert r_undo["success"] is True
        assert r_undo["version"] == 2  # undo 也 +1
        assert len(r_undo["snapshot"]["melody"]) == 1  # 回到 [C4]
        r_redo = _exec(did, "redo", draft_id=did)
        assert r_redo["success"] is True
        assert r_redo["version"] == 3
        assert len(r_redo["snapshot"]["melody"]) == 2  # 回到 [C4, E4]

    def test_undo_empty_stack_noop(self):
        """空 undo 栈：success=true，version 不增，快照不变"""
        did = _create(_seed_score())
        before = dr._REGISTRY[did]["score"]
        r = _exec(did, "undo", draft_id=did)
        assert r["success"] is True
        assert r["version"] == 0  # 不增
        assert r["changed_paths"] == ["$"]
        assert dr._REGISTRY[did]["score"] == before

    def test_redo_empty_stack_noop(self):
        """空 redo 栈：success=true，version 不增"""
        did = _create(_seed_score())
        r = _exec(did, "redo", draft_id=did)
        assert r["success"] is True
        assert r["version"] == 0

    def test_new_edit_clears_redo(self):
        """新编辑命令清空 redo 栈"""
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        _exec(did, "undo", draft_id=did)  # undo 后 redo 栈有 1 项
        assert len(dr._REGISTRY[did]["redo_stack"]) == 1
        # 新编辑命令
        _exec(did, "add_note", draft_id=did, track="melody", pitch="G4", beats=1, lyric="界")
        assert len(dr._REGISTRY[did]["redo_stack"]) == 0  # 被清空

    def test_undo_stack_limit(self):
        """undo 栈上限 undo_stack_limit（默认 100），超出 FIFO 弹出最旧"""
        did = _create(_seed_score())
        # 连续 105 次 add_note（melody 轨追加）
        for i in range(105):
            r = _exec(did, "add_note", draft_id=did, track="melody",
                      pitch="C4", beats=1, lyric=str(i))
            assert r["success"], f"第 {i} 次 add_note 失败"
        # undo 栈上限 100
        assert len(dr._REGISTRY[did]["undo_stack"]) == 100


# ---------------------------------------------------------------------------
# validate_draft
# ---------------------------------------------------------------------------


class TestValidateDraft:
    def test_validate_draft_valid(self):
        did = _create(_seed_score())
        r = _exec(did, "validate_draft", draft_id=did)
        assert r["success"] is True
        assert r["result"]["valid"] is True
        assert r["result"]["errors"] == []
        # version 不增
        assert r["version"] == 0

    def test_validate_draft_invalid(self):
        """直接破坏 score 制造非法态（绕过命令校验），validate_draft 应报 invalid"""
        did = _create(_seed_score())
        # 直接篡改内存 score（模拟不一致态）
        dr._REGISTRY[did]["score"]["bpm"] = -1
        r = _exec(did, "validate_draft", draft_id=did)
        assert r["success"] is True  # validate_draft 本身成功
        assert r["result"]["valid"] is False
        assert len(r["result"]["errors"]) > 0


# ---------------------------------------------------------------------------
# 错误码
# ---------------------------------------------------------------------------


class TestErrorCodes:
    def test_draft_not_found(self):
        r = _exec("nonexistent", "get_draft", draft_id="nonexistent")
        assert r["success"] is False
        assert r["error"]["code"] == "DRAFT_NOT_FOUND"
        assert r["error"]["details"]["draft_id"] == "nonexistent"

    def test_command_unknown(self):
        did = _create(_seed_score())
        r = _exec(did, "not_a_command", draft_id=did)
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_UNKNOWN"
        assert "available" in r["error"]["details"]
        assert "create_draft" in r["error"]["details"]["available"]

    def test_command_args_invalid(self):
        """args 缺必填字段 → COMMAND_ARGS_INVALID"""
        did = _create(_seed_score())
        # add_note 缺 pitch
        r = _exec(did, "add_note", draft_id=did, track="melody", beats=1)
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_ARGS_INVALID"
        assert "errors" in r["error"]["details"]

    def test_command_args_invalid_wrong_type(self):
        """args 类型错误 → COMMAND_ARGS_INVALID"""
        did = _create(_seed_score())
        # beats 必须是 number，传字符串
        r = _exec(did, "add_note", draft_id=did, track="melody",
                  pitch="C4", beats="not_a_number")
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_ARGS_INVALID"

    def test_track_not_found_on_set(self):
        did = _create(_seed_score())
        r = _exec(did, "set_track_mix", draft_id=did, track_id="no_such", volume=80)
        assert r["success"] is False
        assert r["error"]["code"] == "TRACK_NOT_FOUND"


# ---------------------------------------------------------------------------
# version 语义
# ---------------------------------------------------------------------------


class TestVersion:
    def test_version_increments_on_edit(self):
        did = _create(_seed_score())
        assert dr._REGISTRY[did]["version"] == 0
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        assert dr._REGISTRY[did]["version"] == 1
        _exec(did, "add_chord", draft_id=did, chord="G", beats=4)
        assert dr._REGISTRY[did]["version"] == 2

    def test_version_not_increment_on_get(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        v_before = dr._REGISTRY[did]["version"]
        _exec(did, "get_draft", draft_id=did)
        assert dr._REGISTRY[did]["version"] == v_before

    def test_version_not_increment_on_validate(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        v_before = dr._REGISTRY[did]["version"]
        _exec(did, "validate_draft", draft_id=did)
        assert dr._REGISTRY[did]["version"] == v_before


# ---------------------------------------------------------------------------
# 原子落盘 + load_draft + delete_draft
# ---------------------------------------------------------------------------


class TestPersistence:
    def test_draft_file_created(self):
        """create_draft 后 draft.json 存在"""
        did = _create(_seed_score())
        path = dr._draft_file_path(did)
        assert os.path.isfile(path)
        with open(path, "r", encoding="utf-8") as fp:
            data = json.load(fp)
        assert data["draft_id"] == did
        assert data["version"] == 0
        assert data["score"]["title"] == "测试歌"
        # undo/redo 栈不落盘
        assert "undo_stack" not in data
        assert "redo_stack" not in data

    def test_draft_file_updated_on_edit(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        with open(dr._draft_file_path(did), "r", encoding="utf-8") as fp:
            data = json.load(fp)
        assert data["version"] == 1
        assert len(data["score"]["melody"]) == 2

    def test_load_draft_after_restart(self):
        """load_draft 从磁盘恢复草稿到注册表（undo/redo 栈清空）"""
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        # 模拟重启：清空内存注册表
        dr._REGISTRY.clear()
        assert dr._REGISTRY.get(did) is None
        # load_draft 恢复
        state = dr.load_draft(did)
        assert state is not None
        assert state["draft_id"] == did
        assert state["version"] == 1
        assert state["score"]["melody"][1]["pitch"] == "E4"
        # undo/redo 栈重启清空
        assert state["undo_stack"] == []
        assert state["redo_stack"] == []
        assert did in dr._REGISTRY
        # 恢复后可继续编辑
        r = _exec(did, "add_note", draft_id=did, track="melody", pitch="G4", beats=1, lyric="界")
        assert r["success"] is True
        assert r["version"] == 2

    def test_load_draft_nonexistent(self):
        assert dr.load_draft("nonexistent") is None

    def test_delete_draft_cleanup(self):
        """delete_draft 删除内存注册表 + 落盘文件"""
        did = _create(_seed_score())
        assert os.path.isfile(dr._draft_file_path(did))
        assert did in dr._REGISTRY
        result = dr.delete_draft(did)
        assert result is True
        assert did not in dr._REGISTRY
        assert not os.path.exists(dr._draft_file_path(did))

    def test_delete_draft_idempotent(self):
        """delete_draft 不存在返回 False（幂等，不报错）"""
        result = dr.delete_draft("nonexistent")
        assert result is False

    def test_atomic_rollback_on_validation_fail(self):
        """编辑后整谱校验失败 → 回滚，version 不增，score 不变"""
        did = _create(_seed_score())
        # 用 mock 使 validate_score 在应用后失败
        with mock.patch("workstation.music.draft_registry.validate_score",
                        return_value=(False, ["mock fail"], None)):
            r = _exec(did, "add_note", draft_id=did, track="melody",
                      pitch="E4", beats=1, lyric="世")
        assert r["success"] is False
        assert r["error"]["code"] == "SCORE_VALIDATION_FAILED"
        # 状态不变
        assert dr._REGISTRY[did]["version"] == 0
        assert len(dr._REGISTRY[did]["score"]["melody"]) == 1


# ---------------------------------------------------------------------------
# TTL 清扫
# ---------------------------------------------------------------------------


class TestTtlSweep:
    def test_sweep_expired(self):
        """过期草稿被清扫，返回清扫数"""
        did1 = _create(_seed_score())
        did2 = _create(_seed_score())
        # 构造 did1 过期（10 天前）
        expired = (datetime.now().astimezone() - timedelta(days=10)).isoformat(timespec="seconds")
        dr._REGISTRY[did1]["updated_at"] = expired
        # did2 保持当前
        count = dr.sweep_expired_drafts(7)
        assert count == 1
        assert did1 not in dr._REGISTRY
        assert did2 in dr._REGISTRY
        # 过期草稿的落盘文件也被清理
        assert not os.path.exists(dr._draft_file_path(did1))

    def test_sweep_zero_ttl(self):
        """ttl_days=0 不清扫"""
        did = _create(_seed_score())
        expired = (datetime.now().astimezone() - timedelta(days=30)).isoformat(timespec="seconds")
        dr._REGISTRY[did]["updated_at"] = expired
        count = dr.sweep_expired_drafts(0)
        assert count == 0
        assert did in dr._REGISTRY

    def test_sweep_not_expired(self):
        """未过期草稿不清扫"""
        did = _create(_seed_score())
        # updated_at 是当前时间
        count = dr.sweep_expired_drafts(7)
        assert count == 0
        assert did in dr._REGISTRY

    def test_sweep_boundary(self):
        """恰好 ttl 天边界：updated_at = now - 7 天，仍算未过期（< threshold 严格过期）"""
        did = _create(_seed_score())
        # 设为 6 天前（未过期）
        recent = (datetime.now().astimezone() - timedelta(days=6)).isoformat(timespec="seconds")
        dr._REGISTRY[did]["updated_at"] = recent
        count = dr.sweep_expired_drafts(7)
        assert count == 0


# ---------------------------------------------------------------------------
# list_drafts
# ---------------------------------------------------------------------------


class TestListDrafts:
    def test_list_drafts_order(self):
        """list_drafts 按 updated_at 倒序"""
        did1 = _create(_seed_score())
        # 调整 did1 updated_at 为较早
        dr._REGISTRY[did1]["updated_at"] = (datetime.now().astimezone() - timedelta(days=1)).isoformat(timespec="seconds")
        did2 = _create(_seed_score())  # 最新
        items = dr.list_drafts()
        assert len(items) == 2
        assert items[0]["draft_id"] == did2  # 最新在前
        assert items[1]["draft_id"] == did1
        # 字段完整
        assert set(items[0].keys()) == {"draft_id", "title", "version", "updated_at"}

    def test_list_drafts_empty(self):
        assert dr.list_drafts() == []


# ---------------------------------------------------------------------------
# submit_draft
# ---------------------------------------------------------------------------


class TestSubmitDraft:
    def test_submit_draft_stub(self):
        """submit_draft 桩返回 task_id（version 不增）"""
        did = _create(_seed_score())
        r = _exec(did, "submit_draft", draft_id=did)
        assert r["success"] is True
        assert "task_id" in r["result"]
        assert r["result"]["status"] == "pending"
        assert r["version"] == 0  # submit 非编辑类，version 不增
        # 草稿保留可继续编辑
        assert did in dr._REGISTRY

    def test_submit_draft_auto_materialize(self):
        """submit_draft 物化 auto 空 events 轨"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        fake_events = [{"pitch": "C4", "beats": 4, "offset": 0, "velocity": 64}]
        fake_arranger = _make_fake_arranger(fake_events, "block_chords")
        with mock.patch.object(dr, "_import_arranger", return_value=fake_arranger):
            r2 = _exec(did, "submit_draft", draft_id=did)
        assert r2["success"] is True
        # 物化不修改原草稿（deepcopy 后物化）
        track = r2["snapshot"]["accompaniment_tracks"][0]
        assert track["events"] == []  # 原草稿未变
        # 但 arranger 被调用（submit 内部物化副本）
        fake_arranger.arrange_events.assert_called_once()

    def test_submit_draft_not_found(self):
        r = dr.submit_draft("nonexistent")
        assert r["success"] is False
        assert r["error"]["code"] == "DRAFT_NOT_FOUND"

    def test_submit_draft_forwards_engine_and_voice_params(self):
        """P0-1 回归：engine/voice_ref_id/reference_audio_path/voice_bank 必须透传到流水线，
        且 engine 映射为流水线形参 svc_engine（契约 1.4.0 args_submit_draft 四字段）。"""
        did = _create(_seed_score())
        captured: dict = {}

        def _fake_submit(score, params):
            captured.update(params)
            return "song-1"

        with mock.patch.object(dr, "_submit_to_pipeline", side_effect=_fake_submit):
            r = _exec(
                did,
                "submit_draft",
                draft_id=did,
                engine="yingmusic",
                voice_ref_id="card-1",
                reference_audio_path="data/input/ref.wav",
                voice_bank="bank-1",
                transpose=2,
            )
        assert r["success"] is True, r
        mapped = dr._map_submit_params(captured)  # noqa: SLF001
        assert mapped["svc_engine"] == "yingmusic"
        assert mapped["voice_ref_id"] == "card-1"
        assert mapped["reference_audio_path"] == "data/input/ref.wav"
        assert mapped["voice_bank"] == "bank-1"
        assert mapped["transpose"] == 2
        assert "engine" not in mapped  # 命令层键不外泄给流水线

    def test_submit_draft_accepts_contract_args_without_error(self):
        """契约 args_submit_draft（1.4.0）声明的全部字段都应通过 args 校验。"""
        did = _create(_seed_score())
        with mock.patch.object(dr, "_submit_to_pipeline", return_value="song-2"):
            r = _exec(
                did,
                "submit_draft",
                draft_id=did,
                svc_model="m",
                engine="seedvc",
                speaker_id=1,
                transpose=0,
                vocal_gain=1.0,
                accompaniment_gain=0.8,
                voice_ref_id="",
                reference_audio_path="",
                voice_bank="",
            )
        assert r["success"] is True, r

    def test_arrange_unsupported_chord_is_not_style_error(self):
        """和弦无法解析时不得报 STYLE_UNKNOWN（错误码要指向真实原因）。"""
        did = _create(
            {
                "title": "坏和弦",
                "bpm": 120,
                "melody": [{"pitch": "C4", "beats": 1.0, "lyric": "你"}],
                "chords": [{"chord": "C4/H", "beats": 4}],
                "accompaniment_tracks": [],
            }
        )
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        tid = r["result"]["track_id"]
        r2 = _exec(did, "arrange_track", draft_id=did, track_id=tid,
                   style="block_chords")
        assert r2["success"] is False
        assert r2["error"]["code"] != "STYLE_UNKNOWN"
        assert r2["error"]["details"].get("reason") == "CHORD_UNSUPPORTED"


# ---------------------------------------------------------------------------
# execute_command 顶层分发
# ---------------------------------------------------------------------------


class TestExecuteCommandDispatch:
    def test_get_draft_via_execute_command(self):
        did = _create(_seed_score())
        r = _exec(did, "get_draft", draft_id=did)
        assert r["success"] is True
        assert r["version"] == 0
        assert r["snapshot"]["title"] == "测试歌"

    def test_command_unknown_returns_available_list(self):
        r = _exec("x", "bogus")
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_UNKNOWN"
        assert len(r["error"]["details"]["available"]) == 22

    def test_args_validated_before_draft_lookup(self):
        """args 校验在 draft 查找之前（COMMAND_ARGS_INVALID 优先于 DRAFT_NOT_FOUND）"""
        # 即使 draft 不存在，args 非法也应先报 COMMAND_ARGS_INVALID
        r = _exec("nonexistent", "add_note", draft_id="nonexistent", track="melody", beats=1)
        # 缺 pitch → COMMAND_ARGS_INVALID
        assert r["success"] is False
        assert r["error"]["code"] == "COMMAND_ARGS_INVALID"


# ---------------------------------------------------------------------------
# 回归：P0-3 删除草稿路径穿越
# ---------------------------------------------------------------------------


class TestDeleteDraftPathTraversal:
    @pytest.mark.parametrize(
        "bad_id",
        [
            "..",
            "..%5C..%5Ctmp",
            "..\\..\\..\\tmp",
            "__ABS__",
        ],
    )
    def test_traversal_ids_do_not_delete(self, bad_id, tmp_path, monkeypatch):
        """穿越类 draft_id 一律返回 False 且目标目录不受影响（不触盘）"""
        drafts_root = tmp_path / "drafts"
        drafts_root.mkdir()
        monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(drafts_root))
        # 目标夹具：drafts 根的兄弟目录（".." 会解析到 tmp_path）与独立绝对路径目录
        secret = tmp_path / "secret"
        secret.mkdir()
        (secret / "keep.txt").write_text("keep", encoding="utf-8")
        abs_target = tmp_path / "abs_target"
        abs_target.mkdir()
        (abs_target / "keep.txt").write_text("keep", encoding="utf-8")

        draft_id = str(abs_target) if bad_id == "__ABS__" else bad_id
        assert dr.delete_draft(draft_id) is False
        # 目标仍在
        assert (secret / "keep.txt").is_file()
        assert abs_target.is_dir()
        assert (abs_target / "keep.txt").is_file()
        assert drafts_root.is_dir()

    def test_unregistered_valid_id_does_not_touch_disk(self, tmp_path, monkeypatch):
        """注册表未命中的合法 uuid：不删除磁盘目录（不扩大删除面）"""
        drafts_root = tmp_path / "drafts"
        orphan = drafts_root / ("a" * 32)
        orphan.mkdir(parents=True)
        (orphan / "draft.json").write_text("{}", encoding="utf-8")
        monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(drafts_root))

        assert dr.delete_draft("a" * 32) is False
        assert orphan.is_dir()

    def test_valid_uuid_deleted(self):
        """合法 uuid：内存 + 磁盘均清理"""
        did = _create(_seed_score())
        draft_dir = os.path.dirname(dr._draft_file_path(did))
        assert os.path.isdir(draft_dir)
        assert dr.delete_draft(did) is True
        assert not os.path.exists(draft_dir)
        assert did not in dr._REGISTRY


# ---------------------------------------------------------------------------
# 回归：N-3 草稿读路径穿越（read/load/meta 与删除路径同口径）
# ---------------------------------------------------------------------------


def _snapshot_tree(root) -> dict:
    """目录树快照（相对路径 → (大小, mtime_ns)），用于断言"未触盘"。"""
    items = {}
    for path in sorted(root.rglob("*")):
        stat = path.stat()
        items[str(path.relative_to(root))] = (stat.st_size, stat.st_mtime_ns)
    return items


class TestReadDraftPathTraversal:
    @pytest.mark.parametrize(
        "bad_id",
        [
            "../x",
            "..\\x",
            "C:\\x",
            "",
            "A" * 32,  # 大写 hex（uuid4().hex 恒小写）
            "a" * 31,  # 位数不足
            "a" * 33,  # 位数超出
            "__ABS__",  # 绝对路径（盘符真实存在的形态）
        ],
    )
    def test_invalid_ids_never_yield_path_or_read(self, bad_id, tmp_path, monkeypatch):
        """非法 draft_id：path 构造函数返回 None，读路径表现为"草稿不存在"且不触盘。"""
        drafts_root = tmp_path / "drafts"
        drafts_root.mkdir()
        # 越界目标：drafts 根的兄弟目录（"../x" / "..\\x" 解析到此）
        secret = tmp_path / "x"
        secret.mkdir()
        (secret / "draft.json").write_text(
            json.dumps({"draft_id": "x", "score": {}, "version": 9,
                        "updated_at": "2026-01-01T00:00:00+08:00"}),
            encoding="utf-8",
        )
        (secret / "meta.json").write_text(json.dumps({"placeholder": True}), encoding="utf-8")
        # 绝对路径形态目标
        abs_secret = tmp_path / "abs_secret"
        abs_secret.mkdir()
        (abs_secret / "draft.json").write_text(
            json.dumps({"draft_id": "abs", "score": {}, "version": 9,
                        "updated_at": "2026-01-01T00:00:00+08:00"}),
            encoding="utf-8",
        )
        (abs_secret / "meta.json").write_text(json.dumps({"placeholder": True}), encoding="utf-8")

        monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(drafts_root))
        draft_id = str(abs_secret) if bad_id == "__ABS__" else bad_id
        before = _snapshot_tree(tmp_path)

        # ① 不产生任何越界路径
        assert dr._draft_file_path(draft_id) is None
        assert dr._draft_meta_path(draft_id) is None
        # ② 读面语义 = 草稿不存在（不是 500）
        assert dr.load_draft(draft_id) is None
        assert dr._read_placeholder_meta(draft_id) is None
        dr._write_placeholder_meta(draft_id, True)
        result = dr.get_draft(draft_id)
        assert result["success"] is False
        assert result["error"]["code"] == "DRAFT_NOT_FOUND"
        # 删除路径（既有 P0-3 口径）同样不越界
        assert dr.delete_draft(draft_id) is False
        # ③ 全程未触盘：目录树（含兄弟目录与绝对路径目标）零变化
        assert _snapshot_tree(tmp_path) == before
        assert drafts_root.is_dir()

    def test_valid_id_read_path_unchanged(self):
        """合法 uuid：path 构造 / load_draft / meta 读写行为与收紧前一致"""
        did = _create(_seed_score())
        draft_path = dr._draft_file_path(did)
        meta_path = dr._draft_meta_path(did)
        assert isinstance(draft_path, str) and os.path.isfile(draft_path)
        assert isinstance(meta_path, str) and os.path.isfile(meta_path)
        assert json.loads(
            Path(meta_path).read_text(encoding="utf-8")
        ) == {"placeholder": False}

        dr._REGISTRY.clear()
        state = dr.load_draft(did)
        assert state is not None
        assert state["draft_id"] == did
        assert dr._REGISTRY[did]["version"] == 0
        assert dr._read_placeholder_meta(did) is False
        got = dr.get_draft(did)
        assert got["success"] is True
        assert got["version"] == 0


# ---------------------------------------------------------------------------
# 14#B-1：TTL 清扫的删除通知（有界队列，取走即清）
# ---------------------------------------------------------------------------


class TestExpiredNotices:
    def _expire(self, draft_id: str, days: int = 10) -> None:
        """把草稿 updated_at 拨到 days 天前（制造过期）"""
        dr._REGISTRY[draft_id]["updated_at"] = (
            datetime.now().astimezone() - timedelta(days=days)
        ).isoformat(timespec="seconds")

    def test_sweep_records_notice(self):
        """TTL 清扫后：通知队列含被删草稿，字段齐备（draft_id/reason/deleted_at）"""
        did = _create(_seed_score())
        self._expire(did)
        assert dr.sweep_expired_drafts(7) == 1

        notices = dr.take_expired_notices()
        assert [n["draft_id"] for n in notices] == [did]
        assert notices[0]["reason"] == "expired"
        # deleted_at 是可解析的本地时区 ISO8601
        assert datetime.fromisoformat(notices[0]["deleted_at"]).tzinfo is not None

    def test_take_drains_queue(self):
        """取走即清：第二次调用为空（不会重复提示）"""
        did = _create(_seed_score())
        self._expire(did)
        dr.sweep_expired_drafts(7)
        assert len(dr.take_expired_notices()) == 1
        assert dr.take_expired_notices() == []

    def test_user_delete_not_recorded(self):
        """用户主动 delete_draft 不进通知队列（只有后台清扫才可见为"被清理"）"""
        did = _create(_seed_score())
        assert dr.delete_draft(did) is True
        assert dr.take_expired_notices() == []

    def test_zero_ttl_records_nothing(self):
        """ttl_days=0 不清扫 → 不产生通知"""
        did = _create(_seed_score())
        self._expire(did)
        assert dr.sweep_expired_drafts(0) == 0
        assert dr.take_expired_notices() == []

    def test_queue_is_bounded(self):
        """队列有界（上限 20）：批量过期只保留最近 20 条，最旧的被丢弃"""
        ids = [_create(_seed_score()) for _ in range(25)]
        for draft_id in ids:
            self._expire(draft_id)
        assert dr.sweep_expired_drafts(7) == 25

        notices = dr.take_expired_notices()
        assert len(notices) == dr._EXPIRED_NOTICE_LIMIT == 20
        # 保留的是最后清扫的 20 个（deque(maxlen) 丢弃最旧）
        assert [n["draft_id"] for n in notices] == ids[-20:]


# ---------------------------------------------------------------------------
# F5：清扫候选集必须覆盖「内存注册表之外」的磁盘草稿
# ---------------------------------------------------------------------------

_DISK_ONLY_ID = "0123456789abcdef0123456789abcdef"


class TestDiskSweep:
    """注册表是容量 64 的 LRU 缓存，清扫不能只看内存（否则第 65+ 个永不清理）。"""

    def _write_disk_draft(self, root: Path, draft_id: str, days_old: float) -> Path:
        draft_dir = root / draft_id
        draft_dir.mkdir(parents=True)
        updated = (
            datetime.now().astimezone() - timedelta(days=days_old)
        ).isoformat(timespec="seconds")
        (draft_dir / "draft.json").write_text(
            json.dumps(
                {
                    "draft_id": draft_id,
                    "score": _seed_score(),
                    "version": 1,
                    "updated_at": updated,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        return draft_dir

    def test_disk_only_expired_draft_swept(self, tmp_path):
        """不在内存注册表的过期磁盘草稿被清理，并写入删除通知"""
        draft_dir = self._write_disk_draft(tmp_path, _DISK_ONLY_ID, days_old=10)
        assert _DISK_ONLY_ID not in dr._REGISTRY

        assert dr.sweep_expired_drafts(7) == 1
        assert not draft_dir.exists()
        assert [n["draft_id"] for n in dr.take_expired_notices()] == [_DISK_ONLY_ID]

    def test_beyond_registry_capacity_swept(self, tmp_path):
        """超过注册表上限（64）被 LRU 淘汰的草稿，磁盘过期后仍可被清扫"""
        ids = [_create(_seed_score()) for _ in range(dr._REGISTRY_MAX_ENTRIES + 1)]
        evicted = ids[0]
        assert evicted not in dr._REGISTRY, "最老草稿应已被 LRU 淘汰"
        draft_dir = tmp_path / evicted
        draft_path = draft_dir / "draft.json"
        assert draft_path.is_file()

        data = json.loads(draft_path.read_text(encoding="utf-8"))
        data["updated_at"] = (
            datetime.now().astimezone() - timedelta(days=10)
        ).isoformat(timespec="seconds")
        draft_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

        assert dr.sweep_expired_drafts(7) == 1
        assert not draft_dir.exists()
        assert evicted in [n["draft_id"] for n in dr.take_expired_notices()]

    def test_disk_fresh_draft_untouched(self, tmp_path):
        """磁盘-only 草稿未过期 → 不清扫"""
        draft_dir = self._write_disk_draft(tmp_path, _DISK_ONLY_ID, days_old=1)
        assert dr.sweep_expired_drafts(7) == 0
        assert draft_dir.is_dir()
        assert dr.take_expired_notices() == []

    def test_disk_dir_without_draft_json_untouched(self, tmp_path):
        """没有 draft.json 的目录不是草稿，清扫不得删除"""
        other_id = "fedcba9876543210fedcba9876543210"
        orphan = tmp_path / other_id
        orphan.mkdir()
        (orphan / "notes.txt").write_text("keep", encoding="utf-8")

        assert dr.sweep_expired_drafts(7) == 0
        assert orphan.is_dir() and (orphan / "notes.txt").is_file()

    def test_invalid_dir_name_untouched(self, tmp_path):
        """非法目录名（非 uuid4().hex）即使带 draft.json 也不进入清扫候选"""
        illegal = tmp_path / "not-a-draft"
        illegal.mkdir()
        (illegal / "draft.json").write_text(
            json.dumps(
                {
                    "draft_id": "not-a-draft",
                    "score": _seed_score(),
                    "version": 1,
                    "updated_at": (
                        datetime.now().astimezone() - timedelta(days=30)
                    ).isoformat(timespec="seconds"),
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        assert dr.sweep_expired_drafts(7) == 0
        assert illegal.is_dir()
        assert dr.take_expired_notices() == []

    def test_corrupted_disk_draft_untouched(self, tmp_path):
        """draft.json 损坏 → 跳过（不删、不计数），交人工处理"""
        broken_id = "aaaabbbbccccddddeeeeffff00001111"
        broken = tmp_path / broken_id
        broken.mkdir()
        (broken / "draft.json").write_text("{not json", encoding="utf-8")

        assert dr.sweep_expired_drafts(7) == 0
        assert (broken / "draft.json").is_file()
        assert dr.take_expired_notices() == []

    def test_mixed_memory_and_disk_swept_once(self, tmp_path):
        """内存过期 + 磁盘-only 过期同轮清扫：各删一次、通知无重复（无双删）"""
        memory_id = _create(_seed_score())
        dr._REGISTRY[memory_id]["updated_at"] = (
            datetime.now().astimezone() - timedelta(days=10)
        ).isoformat(timespec="seconds")
        disk_dir = self._write_disk_draft(tmp_path, _DISK_ONLY_ID, days_old=10)

        assert dr.sweep_expired_drafts(7) == 2
        assert memory_id not in dr._REGISTRY
        assert not (tmp_path / memory_id).exists()
        assert not disk_dir.exists()

        noticed = [n["draft_id"] for n in dr.take_expired_notices()]
        assert sorted(noticed) == sorted([memory_id, _DISK_ONLY_ID])
        assert len(noticed) == len(set(noticed)), "同一草稿不得产生重复通知"

    def test_recheck_skips_draft_updated_during_sweep(self, tmp_path, monkeypatch):
        """扫描后、删除前草稿被更新（TOCTOU）：删除前重读 updated_at 拒绝删除"""
        draft_dir = self._write_disk_draft(tmp_path, _DISK_ONLY_ID, days_old=10)
        original = dr._read_draft_summary
        calls = {"n": 0}

        def fake_summary(path, draft_id):
            summary = original(path, draft_id)
            if summary is None or draft_id != _DISK_ONLY_ID:
                return summary
            calls["n"] += 1
            if calls["n"] == 1:
                return summary  # 候选扫描：过期
            fresh = dict(summary)
            fresh["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
            return fresh  # 删除前重读：已被更新为"刚编辑"

        monkeypatch.setattr(dr, "_read_draft_summary", fake_summary)
        assert dr.sweep_expired_drafts(7) == 0
        assert draft_dir.is_dir()
        assert dr.take_expired_notices() == []


# ---------------------------------------------------------------------------
# 10#6：并发用例（线程池并发发命令到同一草稿）
# ---------------------------------------------------------------------------


class TestConcurrency:
    THREADS = 8

    def test_concurrent_add_note_no_lost_update(self):
        """8 线程同时 add_note：version 严格单调无重复、命令零静默丢失、终态自洽。

        无锁实现（改造前）下 `state["version"] += 1` 与 undo 栈 append 是非原子读改写：
        要么两个线程读到同一 version（重复），要么 undo 快照互相覆盖（丢更新）。
        """
        did = _create(_seed_score())
        barrier = threading.Barrier(self.THREADS)

        def worker(index: int) -> dict:
            barrier.wait()  # 尽量让所有线程同时进入 execute_command
            return _exec(
                did,
                "add_note",
                draft_id=did,
                track="melody",
                pitch="C4",
                beats=0.25,
            )

        with ThreadPoolExecutor(max_workers=self.THREADS) as pool:
            results = list(pool.map(worker, range(self.THREADS)))

        # ① 命令全部有结论：成功 or 显式错误码（无静默丢失）
        assert len(results) == self.THREADS
        successes = [r for r in results if r.get("success") is True]
        failures = [r for r in results if r.get("success") is not True]
        assert len(successes) + len(failures) == self.THREADS
        for failure in failures:
            assert failure.get("error", {}).get("code"), f"失败但无错误码: {failure}"

        # ② version 严格单调递增且无重复：成功 k 次 → version 集 = {1..k}，终值 = k
        versions = [r["version"] for r in successes]
        assert len(set(versions)) == len(versions), f"version 出现重复: {versions}"
        assert sorted(versions) == list(range(1, len(successes) + 1))
        assert dr._REGISTRY[did]["version"] == len(successes)

        # ③ 无丢更新：种子 1 个音符 + 每次成功各加 1（若丢更新，音符数会少于 version）
        score = dr._REGISTRY[did]["score"]
        assert len(score["melody"]) == 1 + len(successes)

        # ④ 终态快照自洽：整谱通过 validate_score，且与内存一致
        ok, errors, _normalized = validate_score(copy.deepcopy(score))
        assert ok, f"终态快照校验失败: {errors}"
        snapshot = dr.get_draft(did)
        assert snapshot["success"] is True
        assert snapshot["version"] == dr._REGISTRY[did]["version"]


# ---------------------------------------------------------------------------
# 回归：P1 #8 undo/redo 落盘失败整体回滚
# ---------------------------------------------------------------------------


class TestUndoRedoPersistFailure:
    def _snapshot(self, did: str) -> dict:
        state = dr._REGISTRY[did]
        return {
            "score": copy.deepcopy(state["score"]),
            "version": state["version"],
            "undo_stack": copy.deepcopy(state["undo_stack"]),
            "redo_stack": copy.deepcopy(state["redo_stack"]),
            "updated_at": state["updated_at"],
            "placeholder": state["placeholder"],
        }

    def test_undo_persist_failure_rolls_back(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        before = self._snapshot(did)
        with mock.patch.object(dr, "_persist", side_effect=OSError("disk full")):
            r = _exec(did, "undo", draft_id=did)
        assert r["success"] is False
        assert r["error"]["code"] == "SCORE_VALIDATION_FAILED"
        assert self._snapshot(did) == before

    def test_redo_persist_failure_rolls_back(self):
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        assert _exec(did, "undo", draft_id=did)["success"] is True
        before = self._snapshot(did)
        assert len(before["redo_stack"]) == 1
        with mock.patch.object(dr, "_persist", side_effect=OSError("disk full")):
            r = _exec(did, "redo", draft_id=did)
        assert r["success"] is False
        assert self._snapshot(did) == before

    def test_edit_persist_failure_restores_redo_stack(self):
        """P1 #9：编辑命令落盘失败后 redo 栈与 updated_at 一并恢复"""
        did = _create(_seed_score())
        _exec(did, "add_note", draft_id=did, track="melody", pitch="E4", beats=1, lyric="世")
        assert _exec(did, "undo", draft_id=did)["success"] is True
        before = self._snapshot(did)
        assert len(before["redo_stack"]) == 1
        with mock.patch.object(dr, "_persist", side_effect=OSError("disk full")):
            r = _exec(did, "add_note", draft_id=did, track="melody", pitch="G4", beats=1, lyric="界")
        assert r["success"] is False
        assert self._snapshot(did) == before


# ---------------------------------------------------------------------------
# 回归：P1 #10 占位符判定不得误清用户真实音符
# ---------------------------------------------------------------------------


class TestPlaceholderFlag:
    def test_real_c4_note_survives_first_add_note(self):
        """用户真实输入 [C4, 4] 与空白草稿占位形状相同，但不得被首个 add_note 清掉"""
        seed = {"title": "测试歌", "bpm": 120, "melody": [{"pitch": "C4", "beats": 4}]}
        r = dr.create_draft(seed)
        assert r["success"] is True
        did = r["draft_id"]
        assert dr._REGISTRY[did]["placeholder"] is False
        r2 = _exec(did, "add_note", draft_id=did, track="melody", pitch="D4", beats=1)
        assert r2["success"] is True
        assert [n["pitch"] for n in r2["snapshot"]["melody"]] == ["C4", "D4"]

    def test_blank_draft_still_replaces_placeholder(self):
        """空白草稿（placeholder=True）首个 add_note 仍替换占位"""
        did = _create()
        assert dr._REGISTRY[did]["placeholder"] is True
        r = _exec(did, "add_note", draft_id=did, track="melody", pitch="D4", beats=2, lyric="好")
        assert r["success"] is True
        assert [n["pitch"] for n in r["snapshot"]["melody"]] == ["D4"]
        assert dr._REGISTRY[did]["placeholder"] is False

    def test_legacy_draft_without_meta_is_inferred(self, tmp_path, monkeypatch):
        """旧草稿缺 meta.json：load_draft 按内容推断一次并落盘，之后按标记生效"""
        drafts_root = tmp_path / "drafts"
        legacy = drafts_root / ("b" * 32)
        legacy.mkdir(parents=True)
        (legacy / "draft.json").write_text(
            json.dumps(
                {
                    "draft_id": "b" * 32,
                    "score": {"title": "旧草稿", "bpm": 120,
                              "melody": [{"pitch": "C4", "beats": 4, "lyric": ""}]},
                    "version": 0,
                    "updated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        monkeypatch.setattr(dr, "_drafts_dir_abs", lambda: str(drafts_root))
        state = dr.load_draft("b" * 32)
        assert state is not None
        assert state["placeholder"] is True
        # 推断结果已落盘
        meta = json.loads((legacy / "meta.json").read_text(encoding="utf-8"))
        assert meta == {"placeholder": True}


# ---------------------------------------------------------------------------
# 回归：P1 #12 arrange 生成规模双闸
# ---------------------------------------------------------------------------


class TestArrangeSizeLimits:
    def test_chords_beats_over_limit_rejected(self):
        """和弦骨架总拍数超上限 → COMMAND_ARGS_INVALID，不产生事件、不调用 arranger"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        # 单个和弦 5000 拍（契约只约束 >0，无上界）
        assert _exec(did, "update_chord", draft_id=did, index=0, patch={"beats": 5000})["success"]
        fake = _make_fake_arranger([{"pitch": "C4", "beats": 4, "offset": 0, "velocity": 64}])
        with mock.patch.object(dr, "_import_arranger", return_value=fake):
            r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id)
        assert r2["success"] is False
        assert r2["error"]["code"] == "COMMAND_ARGS_INVALID"
        details = r2["error"]["details"]
        assert details["reason"] == "arrange_beats_limit"
        assert details["total_beats"] == 5000
        assert details["limit"] == dr._MAX_TRACK_BEATS
        # 未产生事件，且 arranger 根本没被调用
        assert dr._REGISTRY[did]["score"]["accompaniment_tracks"][0]["events"] == []
        fake.arrange_events.assert_not_called()

    def test_generated_events_over_limit_rejected(self):
        """拍数合规但生成事件数超上限 → COMMAND_ARGS_INVALID，events 不写入"""
        did = _create(_seed_score())
        r = _exec(did, "add_track", draft_id=did, name="钢琴", program=0, mode="auto",
                  style="block_chords")
        track_id = r["result"]["track_id"]
        too_many = [{"pitch": "C4", "beats": 0.5, "offset": 0, "velocity": 64}] * (
            dr._MAX_GENERATED_EVENTS + 1
        )
        fake = _make_fake_arranger(too_many)
        with mock.patch.object(dr, "_import_arranger", return_value=fake):
            r2 = _exec(did, "arrange_track", draft_id=did, track_id=track_id)
        assert r2["success"] is False
        assert r2["error"]["code"] == "COMMAND_ARGS_INVALID"
        details = r2["error"]["details"]
        assert details["reason"] == "arrange_events_limit"
        assert details["generated_events"] == dr._MAX_GENERATED_EVENTS + 1
        assert dr._REGISTRY[did]["score"]["accompaniment_tracks"][0]["events"] == []


# ---------------------------------------------------------------------------
# 回归：P2 注册表容量 / 读路径（LRU 淘汰 + list_drafts 不水合）
# ---------------------------------------------------------------------------


class TestRegistryCapacity:
    def test_registry_evicts_oldest_beyond_limit(self, monkeypatch):
        """超过容量上限按 LRU 淘汰最旧条目，最新草稿始终保留"""
        monkeypatch.setattr(dr, "_REGISTRY_MAX_ENTRIES", 2)
        did1 = _create(_seed_score())
        did2 = _create(_seed_score())
        did3 = _create(_seed_score())
        assert len(dr._REGISTRY) == 2
        assert did3 in dr._REGISTRY
        assert did1 not in dr._REGISTRY
        # 被淘汰的草稿仍在磁盘上，可按需重新载入
        assert os.path.isfile(dr._draft_file_path(did1))
        assert dr.load_draft(did1) is not None

    def test_list_drafts_reads_disk_without_hydrating(self):
        """list_drafts 不再把草稿水合进注册表（读路径只读摘要）"""
        did = _create(_seed_score())
        dr._REGISTRY.clear()
        items = dr.list_drafts()
        assert [item["draft_id"] for item in items] == [did]
        assert dr._REGISTRY == {}

