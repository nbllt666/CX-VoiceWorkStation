"""音色卡存储层（Task 4）。

目录约定（contracts/voice-ref.schema.json 1.0.0）：
    <voice_library.data_dir>/
        index.json                     # 列表摘要（id/name/tags/quality/pitch/engines/created_at）
        <vr_id>/ref.wav                # 归一化参考音频（16-bit PCM mono 44.1k）
        <vr_id>/preview.wav            # 3–5s 试听片段
        <vr_id>/meta.json              # 完整音色卡（契约校验后落盘）
        ab/<job>/{A,B}.wav, job.json   # A/B 产物（见 abtest.py）

安全口径：
- 所有读写路径先 ``resolve()`` 再断言位于 ``data_dir`` 根内（拒绝 ``..``、绝对路径与符号链接）；
- 卡片创建走 staging 目录 + ``os.replace`` 原子发布；meta/index 走临时文件 + 替换；
- 导入 zip 逐条校验条目路径，解包 staging 位于根内，失败整体清理。

导入冲突：目标 id 已存在或原 id 非法时生成新 id，``meta.source`` 置
``{"kind": "derived", "origin_id": <原 id>}``（契约 additionalProperties=false，
derived_from 只写入 index 摘要，不写入 meta.json）。
"""
from __future__ import annotations

import io
import json
import logging
import os
import re
import shutil
import threading
import uuid
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any, Iterable, Optional, Sequence

import jsonschema
import soundfile as sf

from workstation.config import get_settings
from workstation.contracts import load_contract_json
from workstation.services.voice_refs import analyze, quality
from workstation.services.voice_refs.recommend import ENGINE_IDS

logger = logging.getLogger(__name__)

SCHEMA_VERSION = "1.0.0"
INDEX_FILENAME = "index.json"
INDEX_VERSION = "1.0.0"
CARD_FILENAME = "meta.json"
REFERENCE_FILENAME = "ref.wav"
PREVIEW_FILENAME = "preview.wav"
EXPORT_SUFFIX = ".cxvoice"
LIBRARY_EXPORT_SUFFIX = ".cxvoicelib"

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_MAX_IMPORT_ENTRIES = 5000
_MAX_IMPORT_SIZE_MULTIPLIER = 4
_LOCK = threading.RLock()
_schema_cache: Optional[dict] = None


class VoiceRefError(Exception):
    """音色库领域异常：携带 HTTP 状态码，API 层直接映射。"""

    def __init__(self, message: str, *, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _now_iso() -> str:
    """本地时区 ISO8601（契约 format=date-time）。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


def root_dir() -> Path:
    """音色库根目录（每次读取最新配置，测试可 monkeypatch）。"""
    return Path(get_settings().voice_library.data_dir).resolve()


def ab_dir() -> Path:
    """A/B 产物目录（不存在时创建）。"""
    directory = root_dir() / "ab"
    directory.mkdir(parents=True, exist_ok=True)
    return directory.resolve()


def write_json_atomic(path: Path, payload: Any) -> None:
    """JSON 原子写：同目录临时文件 + ``os.replace``。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        temporary.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _card_schema() -> dict:
    global _schema_cache
    if _schema_cache is None:
        _schema_cache = load_contract_json("voice-ref.schema.json")
    return _schema_cache


def _validate_card(meta: dict) -> None:
    """按冻结契约校验音色卡；不合规抛 VoiceRefError(400)。"""
    try:
        jsonschema.validate(meta, _card_schema(), format_checker=jsonschema.FormatChecker())
    except jsonschema.ValidationError as exc:
        location = "/".join(str(part) for part in exc.absolute_path) or "<root>"
        raise VoiceRefError(f"音色卡不符合契约（{location}）: {exc.message}") from exc
    except jsonschema.SchemaError as exc:  # 契约自身损坏属于服务端错误
        raise VoiceRefError(f"音色卡契约损坏: {exc.message}", status_code=500) from exc


def _new_id() -> str:
    """生成未占用的音色卡 id（vr_ + 12 hex）。"""
    root = root_dir()
    for _ in range(20):
        candidate = f"vr_{uuid.uuid4().hex[:12]}"
        if not (root / candidate).exists():
            return candidate
    raise VoiceRefError("无法分配音色卡 id", status_code=500)


def _safe_card_dir(vr_id: str, *, must_exist: bool = False) -> Path:
    """解析卡片目录并断言仍在根内；符号链接直接拒绝。"""
    if not isinstance(vr_id, str) or not _ID_RE.match(vr_id):
        raise VoiceRefError(f"非法音色卡 id: {vr_id!r}")
    root = root_dir()
    candidate = root / vr_id
    if candidate.is_symlink():
        raise VoiceRefError("非法音色卡路径（拒绝符号链接）")
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise VoiceRefError(f"音色卡路径不可解析: {exc}") from exc
    if not resolved.is_relative_to(root):
        raise VoiceRefError("非法音色卡路径（越出音色库根目录）")
    if must_exist and not resolved.is_dir():
        raise VoiceRefError(f"音色卡不存在: {vr_id}", status_code=404)
    return resolved


def _safe_card_file(card_dir: Path, filename: str) -> Path:
    """解析卡片内文件并断言仍在根内；符号链接直接拒绝。"""
    candidate = card_dir / filename
    if candidate.is_symlink():
        raise VoiceRefError(f"非法音色卡文件（拒绝符号链接）: {filename}")
    try:
        resolved = candidate.resolve()
    except OSError as exc:
        raise VoiceRefError(f"音色卡文件不可解析: {exc}") from exc
    if not resolved.is_relative_to(root_dir()):
        raise VoiceRefError("非法音色卡文件（越出音色库根目录）")
    return resolved


def _clean_name(name: Any, *, fallback: str = "") -> str:
    """名称清洗：去首尾空白，长度 1–80。"""
    value = str(name or "").strip() or str(fallback or "").strip()
    if not value:
        raise VoiceRefError("音色卡名称不能为空")
    if len(value) > 80:
        raise VoiceRefError("音色卡名称不能超过 80 字符")
    return value


def _clean_tags(tags: Any) -> list[str]:
    """标签清洗：接受 list 或逗号分隔字符串，去空去重且每项 ≤32 字符。"""
    if tags is None:
        return []
    if isinstance(tags, str):
        raw: Iterable[Any] = re.split(r"[,，]", tags)
    elif isinstance(tags, (list, tuple)):
        raw = tags
    else:
        raise VoiceRefError("tags 必须是字符串数组或逗号分隔字符串")
    cleaned: list[str] = []
    for item in raw:
        value = str(item or "").strip()
        if not value:
            continue
        if len(value) > 32:
            raise VoiceRefError(f"标签过长（>32 字符）: {value[:16]}…")
        if value not in cleaned:
            cleaned.append(value)
    return cleaned


def _clean_rating(rating: Any) -> int:
    """评分清洗：整数 0–5。"""
    try:
        value = int(rating)
    except (TypeError, ValueError) as exc:
        raise VoiceRefError("rating 必须是 0–5 的整数") from exc
    if value < 0 or value > 5:
        raise VoiceRefError("rating 必须是 0–5 的整数")
    return value


def _summary_from_meta(meta: dict) -> dict:
    """从完整音色卡生成 index 摘要（id/name/tags/quality/pitch/engines/created_at）。"""
    summary = {
        "id": meta["id"],
        "name": meta["name"],
        "tags": list(meta.get("tags") or []),
        "quality": dict(meta.get("quality") or {}),
        "pitch": dict(meta.get("pitch") or {}),
        "engines": list(meta.get("compatible_engines") or []),
        "created_at": meta["created_at"],
    }
    source = meta.get("source") or {}
    if source.get("kind") == "derived" and source.get("origin_id"):
        summary["derived_from"] = source["origin_id"]
    return summary


def _index_path() -> Path:
    return root_dir() / INDEX_FILENAME


def _sort_summaries(cards: list[dict]) -> list[dict]:
    return sorted(
        cards,
        key=lambda item: (str(item.get("created_at") or ""), str(item.get("id") or "")),
    )


def _write_index(cards: Sequence[dict]) -> None:
    write_json_atomic(
        _index_path(),
        {
            "version": INDEX_VERSION,
            "updated_at": _now_iso(),
            "cards": _sort_summaries(list(cards)),
        },
    )


def _rebuild_index() -> list[dict]:
    """扫描卡片目录重建摘要；坏卡片跳过并告警（不阻断整个列表）。"""
    root = root_dir()
    summaries: list[dict] = []
    if root.is_dir():
        for entry in sorted(root.iterdir(), key=lambda p: p.name):
            if not entry.is_dir() or entry.name == "ab" or entry.name.startswith("."):
                continue
            meta_path = entry / CARD_FILENAME
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                _validate_card(meta)
                summaries.append(_summary_from_meta(meta))
            except (OSError, ValueError, jsonschema.ValidationError, VoiceRefError) as exc:
                logger.warning("跳过不可读音色卡 %s: %s", entry.name, exc)
    _write_index(summaries)
    return _sort_summaries(summaries)


def _load_index() -> list[dict]:
    """读取 index.json；缺失/损坏时重建。"""
    path = _index_path()
    if not path.is_file():
        return _rebuild_index()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("音色库 index.json 不可读，重建: %s", exc)
        return _rebuild_index()
    cards = payload.get("cards") if isinstance(payload, dict) else None
    if not isinstance(cards, list):
        return _rebuild_index()
    valid = [
        card
        for card in cards
        if isinstance(card, dict) and isinstance(card.get("id"), str)
    ]
    return _sort_summaries(valid)


def _replace_in_index(meta: dict) -> None:
    """新增/更新索引中的一条摘要（索引与目录保持最终一致）。"""
    with _LOCK:
        cards = [card for card in _load_index() if card.get("id") != meta["id"]]
        cards.append(_summary_from_meta(meta))
        _write_index(cards)


def _remove_from_index(vr_id: str) -> None:
    with _LOCK:
        cards = [card for card in _load_index() if card.get("id") != vr_id]
        _write_index(cards)


def list_summaries() -> list[dict]:
    """列表摘要（只读 index.json，100 卡量级毫秒级返回）。"""
    with _LOCK:
        return _load_index()


def get_card(vr_id: str) -> dict:
    """读取完整音色卡（meta.json 经契约校验）。"""
    card_dir = _safe_card_dir(vr_id, must_exist=True)
    meta_path = _safe_card_file(card_dir, CARD_FILENAME)
    if not meta_path.is_file():
        raise VoiceRefError(f"音色卡缺少 meta.json: {vr_id}", status_code=404)
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise VoiceRefError(f"音色卡 meta.json 不可读: {exc}", status_code=500) from exc
    if not isinstance(meta, dict):
        raise VoiceRefError("音色卡 meta.json 结构非法", status_code=500)
    _validate_card(meta)
    return meta


def resolve_path(vr_id: str) -> Path:
    """返回参考音频绝对路径（SVC 适配器 voice_ref_id → reference_audio_path）。"""
    card_dir = _safe_card_dir(vr_id, must_exist=True)
    reference = _safe_card_file(card_dir, REFERENCE_FILENAME)
    if not reference.is_file():
        raise VoiceRefError(f"音色卡缺少 ref.wav: {vr_id}", status_code=404)
    return reference


def create_card(
    name: str,
    source_path: str | Path,
    *,
    tags: Any = None,
    rating: Any = 0,
    original_filename: Optional[str] = None,
) -> dict:
    """从上传音频创建音色卡：归一化 → 画像 → 质量分 → 原子发布。"""
    cfg = get_settings().voice_library
    fallback_name = Path(str(original_filename or source_path)).stem
    cleaned_name = _clean_name(name, fallback=fallback_name)
    tag_list = _clean_tags(tags)
    rating_value = _clean_rating(rating)

    root = root_dir()
    root.mkdir(parents=True, exist_ok=True)
    vr_id = _new_id()
    staging = root / f".{vr_id}.tmp"
    if staging.exists():
        shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=False, exist_ok=False)
    try:
        analysis = analyze.prepare_reference(source_path, staging, cfg)
        quality_value = quality.evaluate(
            analysis.to_dict(),
            min_duration_seconds=float(cfg.min_duration_seconds),
            max_duration_seconds=float(cfg.max_duration_seconds),
        )
        source: dict[str, Any] = {"kind": "upload"}
        if original_filename:
            source["filename"] = str(original_filename)
        meta = {
            "id": vr_id,
            "name": cleaned_name,
            "created_at": _now_iso(),
            "source": source,
            "audio": {
                "path": REFERENCE_FILENAME,
                "preview_path": PREVIEW_FILENAME,
                "duration_seconds": analysis.duration_seconds,
                "sample_rate": analyze.TARGET_SAMPLE_RATE,
                "channels": analyze.TARGET_CHANNELS,
                "bit_depth": analyze.TARGET_BIT_DEPTH,
            },
            "pitch": dict(analysis.pitch),
            "quality": quality_value,
            "tags": tag_list,
            "rating": rating_value,
            "compatible_engines": list(ENGINE_IDS),
            "schema_version": SCHEMA_VERSION,
        }
        _validate_card(meta)
        write_json_atomic(staging / CARD_FILENAME, meta)
        with _LOCK:
            final = root / vr_id
            if final.exists():
                raise VoiceRefError("音色卡 id 冲突，请重试", status_code=500)
            os.replace(staging, final)
            _replace_in_index(meta)
        logger.info(
            "音色卡已创建: %s (%s, %.2fs, score=%.1f)",
            vr_id,
            meta["name"],
            meta["audio"]["duration_seconds"],
            meta["quality"]["score"],
        )
        return meta
    except analyze.AudioValidationError as exc:
        raise VoiceRefError(str(exc)) from exc
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def update_card(
    vr_id: str,
    *,
    name: Any = None,
    tags: Any = None,
    rating: Any = None,
) -> dict:
    """更新名称/标签/评分（None 表示不修改），返回更新后的完整卡片。"""
    with _LOCK:
        meta = get_card(vr_id)
        if name is not None:
            meta["name"] = _clean_name(name)
        if tags is not None:
            meta["tags"] = _clean_tags(tags)
        if rating is not None:
            meta["rating"] = _clean_rating(rating)
        _validate_card(meta)
        card_dir = _safe_card_dir(vr_id, must_exist=True)
        write_json_atomic(card_dir / CARD_FILENAME, meta)
        _replace_in_index(meta)
        return meta


def delete_card(vr_id: str) -> None:
    """删除卡片目录（ref.wav/preview.wav/meta.json）并同步索引。"""
    with _LOCK:
        card_dir = _safe_card_dir(vr_id, must_exist=True)
        shutil.rmtree(card_dir)
        _remove_from_index(vr_id)
    logger.info("音色卡已删除: %s", vr_id)


def export_card(vr_id: str) -> bytes:
    """导出单卡 ``.cxvoice``（zip{meta.json, ref.wav, preview.wav}）。"""
    meta = get_card(vr_id)
    card_dir = _safe_card_dir(vr_id, must_exist=True)
    reference = _safe_card_file(card_dir, REFERENCE_FILENAME)
    preview = _safe_card_file(card_dir, PREVIEW_FILENAME)
    if not reference.is_file():
        raise VoiceRefError(f"音色卡缺少 ref.wav: {vr_id}", status_code=404)
    if not preview.is_file():
        write_preview_source = analyze.write_preview(reference, preview)
        logger.info("导出时补生成试听片段: %s (%.2fs)", vr_id, write_preview_source)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            CARD_FILENAME,
            json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
        )
        archive.write(reference, REFERENCE_FILENAME)
        archive.write(preview, PREVIEW_FILENAME)
    return buffer.getvalue()


def export_library() -> bytes:
    """导出全部音色卡 ``.cxvoicelib``（zip{cards/<id>/{meta,ref,preview}}）。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for summary in list_summaries():
            vr_id = summary["id"]
            card_dir = _safe_card_dir(vr_id)
            meta_path = _safe_card_file(card_dir, CARD_FILENAME)
            reference = _safe_card_file(card_dir, REFERENCE_FILENAME)
            preview = _safe_card_file(card_dir, PREVIEW_FILENAME)
            if not (meta_path.is_file() and reference.is_file()):
                continue
            archive.write(meta_path, f"cards/{vr_id}/{CARD_FILENAME}")
            archive.write(reference, f"cards/{vr_id}/{REFERENCE_FILENAME}")
            if preview.is_file():
                archive.write(preview, f"cards/{vr_id}/{PREVIEW_FILENAME}")
    return buffer.getvalue()


def _safe_extract(archive_path: Path, destination: Path, max_bytes: int) -> None:
    """解包 zip 到 staging，逐条拒绝绝对路径/``..``/盘符并对总大小设限。"""
    try:
        with zipfile.ZipFile(archive_path) as archive:
            infos = archive.infolist()
            if len(infos) > _MAX_IMPORT_ENTRIES:
                raise VoiceRefError("导入包条目过多，已拒绝")
            total = sum(max(0, info.file_size) for info in infos)
            if total > max_bytes:
                raise VoiceRefError(
                    f"导入包解压后过大（{total // (1024 * 1024)}MB），已拒绝"
                )
            for info in infos:
                raw_name = info.filename.replace("\\", "/")
                posix = PurePosixPath(raw_name)
                if (
                    posix.is_absolute()
                    or re.match(r"^[A-Za-z]:", raw_name)
                    or any(part == ".." for part in posix.parts)
                ):
                    raise VoiceRefError(f"导入包包含非法路径: {info.filename}")
                target = (destination / posix).resolve()
                if not target.is_relative_to(destination.resolve()):
                    raise VoiceRefError(f"导入包包含越界路径: {info.filename}")
                if target == archive_path.resolve():
                    raise VoiceRefError(f"导入包条目覆盖包自身: {info.filename}")
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as source, open(target, "wb") as output:
                    shutil.copyfileobj(source, output)
    except zipfile.BadZipFile as exc:
        raise VoiceRefError(f"导入包不是有效的 zip: {exc}") from exc
    except OSError as exc:
        raise VoiceRefError(f"导入包解包失败: {exc}") from exc


def _collect_import_dirs(staging: Path, suffix: str) -> list[Path]:
    """识别单卡/多卡包结构，返回 meta.json 所在目录列表。"""
    if (staging / CARD_FILENAME).is_file():
        return [staging]
    cards_root = staging / "cards"
    if cards_root.is_dir():
        directories = [
            entry
            for entry in sorted(cards_root.iterdir(), key=lambda p: p.name)
            if entry.is_dir() and (entry / CARD_FILENAME).is_file()
        ]
        if directories:
            return directories
    if suffix == LIBRARY_EXPORT_SUFFIX:
        raise VoiceRefError("不是有效的 .cxvoicelib（缺少 cards/<id>/meta.json）")
    raise VoiceRefError("不是有效的 .cxvoice（缺少 meta.json）")


def _preview_is_conforming(path: Path) -> bool:
    """导入的 preview.wav 是否已符合 44.1k/mono/16-bit 且 1–10s。"""
    try:
        info = sf.info(str(path))
    except Exception:  # noqa: BLE001 - 不可读按需重建
        return False
    duration = float(info.frames) / float(info.samplerate or 1)
    return (
        int(info.samplerate) == analyze.TARGET_SAMPLE_RATE
        and int(info.channels) == analyze.TARGET_CHANNELS
        and (info.subtype or "") == analyze.TARGET_SUBTYPE
        and 1.0 <= duration <= 10.0
    )


def _import_one(source_dir: Path, *, filename_hint: Optional[str] = None) -> dict:
    """导入单个卡片目录（已解包）：校验 → 冲突处理 → 原子发布。"""
    meta_path = source_dir / CARD_FILENAME
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise VoiceRefError(f"导入卡 meta.json 不可读: {exc}") from exc
    if not isinstance(meta, dict):
        raise VoiceRefError("导入卡 meta.json 结构非法")
    _validate_card(meta)

    reference_source = source_dir / REFERENCE_FILENAME
    if not reference_source.is_file():
        raise VoiceRefError("导入卡缺少 ref.wav")

    cfg = get_settings().voice_library
    minimum = float(cfg.min_duration_seconds)
    maximum = float(cfg.max_duration_seconds)
    original_id = str(meta.get("id") or "")
    root = root_dir()
    root.mkdir(parents=True, exist_ok=True)

    conflict = (
        not _ID_RE.match(original_id)
        or (root / original_id).exists()
    )
    vr_id = _new_id() if conflict else original_id
    staging = root / f".{vr_id}.tmp"
    if staging.exists():
        shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=False, exist_ok=False)
    try:
        conforming = analyze.probe_conformance(
            reference_source,
            min_duration_seconds=minimum,
            max_duration_seconds=maximum,
        )
        if conforming is None:
            # 不合规音频：重新归一化并重算画像/质量，保证落盘卡片自洽
            analysis = analyze.prepare_reference(reference_source, staging, cfg)
            meta["pitch"] = dict(analysis.pitch)
            meta["quality"] = quality.evaluate(
                analysis.to_dict(),
                min_duration_seconds=minimum,
                max_duration_seconds=maximum,
            )
            meta["audio"] = {
                "path": REFERENCE_FILENAME,
                "preview_path": PREVIEW_FILENAME,
                "duration_seconds": analysis.duration_seconds,
                "sample_rate": analyze.TARGET_SAMPLE_RATE,
                "channels": analyze.TARGET_CHANNELS,
                "bit_depth": analyze.TARGET_BIT_DEPTH,
            }
        else:
            shutil.copy2(reference_source, staging / REFERENCE_FILENAME)
            preview_source = source_dir / PREVIEW_FILENAME
            if preview_source.is_file() and _preview_is_conforming(preview_source):
                shutil.copy2(preview_source, staging / PREVIEW_FILENAME)
            else:
                analyze.write_preview(
                    staging / REFERENCE_FILENAME, staging / PREVIEW_FILENAME
                )
            meta["audio"] = {
                "path": REFERENCE_FILENAME,
                "preview_path": PREVIEW_FILENAME,
                "duration_seconds": round(float(conforming), 3),
                "sample_rate": analyze.TARGET_SAMPLE_RATE,
                "channels": analyze.TARGET_CHANNELS,
                "bit_depth": analyze.TARGET_BIT_DEPTH,
            }

        meta["id"] = vr_id
        meta["created_at"] = meta.get("created_at") or _now_iso()
        meta["schema_version"] = SCHEMA_VERSION
        meta["source"] = {
            "kind": "derived" if conflict else "import",
            "origin_id": original_id,
        }
        if filename_hint and not conflict:
            meta["source"]["filename"] = filename_hint
        # 保持契约字段齐全与类型正确（tags/rating/compatible_engines 可缺省补全）
        if not isinstance(meta.get("tags"), list):
            meta["tags"] = []
        if not isinstance(meta.get("rating"), int):
            meta["rating"] = _clean_rating(meta.get("rating", 0))
        if not isinstance(meta.get("compatible_engines"), list):
            meta["compatible_engines"] = list(ENGINE_IDS)
        _validate_card(meta)
        write_json_atomic(staging / CARD_FILENAME, meta)
        with _LOCK:
            final = root / vr_id
            if final.exists():
                raise VoiceRefError("导入 id 冲突，请重试", status_code=500)
            os.replace(staging, final)
            _replace_in_index(meta)
        logger.info(
            "音色卡已导入: %s (origin=%s, conflict=%s)", vr_id, original_id, conflict
        )
        return meta
    except analyze.AudioValidationError as exc:
        raise VoiceRefError(f"导入卡音频不合法: {exc}") from exc
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def import_archive(source: str | Path | bytes, filename: str) -> list[dict]:
    """导入 ``.cxvoice`` 单卡包或 ``.cxvoicelib`` 多卡包。

    Args:
        source: 上传包内容（bytes）或已落盘的临时文件路径
        filename: 原始文件名（决定包类型与上限口径）

    Returns:
        已导入的完整音色卡列表（冲突卡片为新的 id）。
    """
    suffix = Path(str(filename)).suffix.lower()
    if suffix not in (EXPORT_SUFFIX, LIBRARY_EXPORT_SUFFIX):
        raise VoiceRefError(
            f"不支持的导入格式: {suffix or '(无扩展名)'}；"
            f"仅允许 {EXPORT_SUFFIX} / {LIBRARY_EXPORT_SUFFIX}"
        )

    max_bytes = max(1, int(get_settings().voice_library.max_upload_mb)) * 1024 * 1024
    root = root_dir()
    root.mkdir(parents=True, exist_ok=True)
    staging = root / f".import-{uuid.uuid4().hex[:12]}.tmp"
    staging.mkdir(parents=False, exist_ok=False)
    archive_path = staging / f"upload{suffix}"
    try:
        if isinstance(source, (bytes, bytearray)):
            if len(source) > max_bytes:
                raise VoiceRefError(
                    f"导入包过大（>{max_bytes // (1024 * 1024)}MB）"
                )
            archive_path.write_bytes(bytes(source))
        else:
            source_path = Path(source)
            if not source_path.is_file():
                raise VoiceRefError("导入包文件不存在")
            if source_path.stat().st_size > max_bytes:
                raise VoiceRefError(
                    f"导入包过大（>{max_bytes // (1024 * 1024)}MB）"
                )
            shutil.copy2(source_path, archive_path)
        _safe_extract(archive_path, staging, max_bytes * _MAX_IMPORT_SIZE_MULTIPLIER)
        card_dirs = _collect_import_dirs(staging, suffix)
        return [_import_one(directory) for directory in card_dirs]
    finally:
        shutil.rmtree(staging, ignore_errors=True)


__all__ = [
    "CARD_FILENAME",
    "EXPORT_SUFFIX",
    "INDEX_FILENAME",
    "LIBRARY_EXPORT_SUFFIX",
    "PREVIEW_FILENAME",
    "REFERENCE_FILENAME",
    "SCHEMA_VERSION",
    "VoiceRefError",
    "ab_dir",
    "create_card",
    "delete_card",
    "export_card",
    "export_library",
    "get_card",
    "import_archive",
    "list_summaries",
    "resolve_path",
    "root_dir",
    "update_card",
    "write_json_atomic",
]
