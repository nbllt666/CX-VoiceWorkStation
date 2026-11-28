"""迁移完整性校验：源全量清单比对 + 契约 MD5 + 断链扫描。

用法：
    python tools/verify_migration.py [--contracts] [--source PATH]
退出码 0 = 全部通过。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = Path(r"C:\CX-O\CX-O-VoiceWorkStation")
SOURCE_CONTRACTS = Path(r"C:\CX-O\.trae\specs\redesign-composition-staff-editor\contracts")

EXCLUDE_DIR_NAMES = {".mypy_cache", ".pytest_cache", "__pycache__", ".git"}

# 断链扫描允许命中的白名单（相对项目根）
SCAN_WHITELIST = {
    "config.default.json",
    "config.json",
    "start.bat",
    "start-dev.bat",
    "start-mcp.bat",
    "install-offline.bat",
    "tools/verify_migration.py",
}

FORBIDDEN_PATTERNS = [
    r"C:\CX-O",
    '".trae", "specs", "redesign-composition-staff-editor"',
    '_BASE_DIR.parent / "CXO-ModelStation"',
    '_BASE_DIR.parent / "DiffSinger"',
]

# 迁移阶段有意修改的文件（spec §4 Impact 已列明）；内容允许与源不同
# T2（共享工具注册表）追加：
# - workstation/services/cxfc_registration.py 改为直接复用 protocols/tool_registry 载荷
# - tools/verify_migration.py 自身随 T2 更新（本文件为校验工具，需在清单内自豁免）
# T10（音频工程后端）追加：
# - workstation/api/audio_files.py 新增 projects 类别（data/projects 受控目录）
# T12（事件流/草稿水合并行分支）追加：
# - workstation/api/music.py、workstation/services/song_pipeline.py 接入事件发布
# T5（SVC API/流水线/工具面接入，spec add-seedvc-yingmusic-engines-and-desktop-distribution）追加：
# - workstation/api/{sovits_svc,duet}.py、workstation/services/{song_pipeline,duet_pipeline}.py
# - tests/{test_contract_alignment,test_song_pipeline,test_duet_pipeline}.py 随统一注册表接线更新
# T5（桌面秒开，spec fix-engine-install-library-conflict-compose-ui）追加：
# - workstation/music/musicxml_import.py：music21 改为惰性导入，避免冷启动阻塞 HTTP 就绪
# - workstation/services/cxfc_registration.py：CXFC 注册/心跳改为后台任务（见上方同名条目）
MODIFIED_ALLOWLIST = {
    "start.bat",
    "tests/test_config.py",
    "tests/test_inventory.py",
    "tests/test_score.py",
    "tests/test_music_api.py",
    "tests/test_contract_alignment.py",
    "tests/test_song_pipeline.py",
    "tests/test_duet_pipeline.py",
    "workstation/config.py",
    "workstation/api/cxfc_plugin.py",
    "workstation/api/audio_files.py",
    "workstation/api/sovits_svc.py",
    "workstation/api/duet.py",
    "workstation/api/music.py",
    "workstation/services/song_pipeline.py",
    "workstation/services/duet_pipeline.py",
    "workstation/services/cxfc_registration.py",
    "workstation/music/draft_registry.py",
    "workstation/music/inventory.py",
    "workstation/music/musicxml_import.py",
    "workstation/main.py",
    "workstation/music/score.py",
    "tools/verify_migration.py",
    "AGENTS.md",
    "requirements.txt",
    "Dockerfile",
    ".dockerignore",
    "workstation/api/audio_files.py",
    "workstation/api/music.py",
    "workstation/services/song_pipeline.py",
    "workstation/services/duet_pipeline.py",
    "workstation/api/duet.py",
    "workstation/protocols/tool_registry.py",
    "workstation/services/cxfc_registration.py",
    "workstation/api/voice_refs.py",
    "workstation/api/svc.py",
    "workstation/api/sovits_svc.py",
    "workstation/services/vocal_analysis.py",
    "tests/test_contract_alignment.py",
    "tests/test_song_pipeline.py",
    "tests/test_duet_pipeline.py",
    "tests/test_protocol_contract.py",
    "tests/test_config_contract.py",
    # 草稿提交用例隔离 music.songs_dir，避免全量回归污染仓库 data/songs
    "tests/test_draft_registry.py",
    # 契约 1.1.0（s0601，2026-11-28）：新增 rename_track → 工具描述与快照、插件断言、根 README 计数同步
    "tests/test_cxfc_plugin.py",
    "tests/fixtures/cxfc_core_tools_snapshot.json",
    "README.md",
}

# 契约文件允许与源契约不同的清单（s0601 变更；默认空 = 冻结后不应有任何差异）
CONTRACT_MODIFIED_ALLOWLIST = {
    # 1.1.0 MINOR：新增第 21 命令 rename_track（只增不改）
    "command-protocol.schema.json",
}

# 契约「仅允许尾部追加」清单：正文必须与源契约逐字节一致，仅可在标记段之后新增。
# 用于 README 这类需要保留冻结历史、又必须记录变更注记的文件。
CONTRACT_APPEND_ONLY = {
    "README.md": "## 变更注记（2026-11-28，s0601）",
}

# 运行时可变数据（不参与逐字节比对）：
# T12 起草稿注册表在启动时 hydrate + TTL 清扫，过期草稿会被合法删除，
# 若纳入比对，校验结果将依赖服务是否已启动/测试是否跑过。
RUNTIME_MUTABLE_PREFIXES = ("data/music/drafts/",)


def md5(path: Path) -> str:
    digest = hashlib.md5()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def md5_text(text: str) -> str:
    """文本（已统一换行）的 MD5，供「仅允许尾部追加」的契约正文比对。"""
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def inventory(root: Path, extra_excludes: set[str] | None = None) -> dict[str, Path]:
    excludes = set(EXCLUDE_DIR_NAMES)
    if extra_excludes:
        excludes |= extra_excludes
    files: dict[str, Path] = {}
    for current, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if d not in excludes]
        for name in names:
            path = Path(current) / name
            try:
                rel = path.relative_to(root).as_posix()
            except ValueError:
                continue
            files[rel] = path
    return files


def check_copy(source: Path, target: Path) -> list[str]:
    problems: list[str] = []
    src = inventory(source)
    dst = inventory(target, extra_excludes={".trae", ".screenshots", ".venv", "node_modules", "vendor", "frontend"})
    for rel, src_path in src.items():
        if rel.startswith(RUNTIME_MUTABLE_PREFIXES):
            continue
        dst_path = dst.get(rel)
        if dst_path is None:
            problems.append(f"缺失: {rel}")
            continue
        if rel in MODIFIED_ALLOWLIST:
            continue
        if src_path.stat().st_size != dst_path.stat().st_size:
            problems.append(f"大小不一致: {rel}")
            continue
        if md5(src_path) != md5(dst_path):
            problems.append(f"MD5 不一致: {rel}")
    # 说明：源清单已排除缓存目录；目标中由本地测试生成的缓存属正常产物，不计为污染。
    return problems


def check_contracts(source_contracts: Path, target_contracts: Path) -> list[str]:
    problems: list[str] = []
    if not source_contracts.is_dir():
        return [f"源契约目录不存在: {source_contracts}"]
    for src in source_contracts.iterdir():
        if not src.is_file():
            continue
        dst = target_contracts / src.name
        if not dst.is_file():
            problems.append(f"契约缺失: {src.name}")
        elif src.name in CONTRACT_MODIFIED_ALLOWLIST:
            continue
        elif src.name in CONTRACT_APPEND_ONLY:
            # 字节级比对：仅允许标记段之后追加；冻结正文必须与源契约逐字节一致
            marker = CONTRACT_APPEND_ONLY[src.name].encode("utf-8")
            target_bytes = dst.read_bytes()
            if marker not in target_bytes:
                problems.append(
                    f"契约追加段落缺失: {src.name}（未找到标记「{CONTRACT_APPEND_ONLY[src.name]}」）"
                )
                continue
            prefix = target_bytes.split(marker, 1)[0].rstrip()
            if hashlib.md5(prefix).hexdigest() != hashlib.md5(src.read_bytes().rstrip()).hexdigest():
                problems.append(f"契约冻结正文被修改: {src.name}（仅允许标记段之后追加）")
        elif md5(src) != md5(dst):
            problems.append(f"契约 MD5 不一致: {src.name}")
    return problems


def _scan_files() -> list[Path]:
    roots = [PROJECT_ROOT / "workstation", PROJECT_ROOT / "tests", PROJECT_ROOT / "tools"]
    files: list[Path] = []
    for root in roots:
        if root.is_dir():
            files.extend(inventory(root).values())
    files.extend(
        p
        for p in PROJECT_ROOT.iterdir()
        if p.is_file() and (p.suffix in {".json", ".bat", ".py"})
    )
    return files


def check_disconnect() -> list[str]:
    problems: list[str] = []
    for path in _scan_files():
        rel = path.relative_to(PROJECT_ROOT).as_posix()
        if rel in SCAN_WHITELIST:
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore").replace("\\\\", "\\")
        except OSError:
            continue
        for pattern in FORBIDDEN_PATTERNS:
            if pattern in text:
                problems.append(f"{rel}: 命中断链模式 {pattern}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--contracts", action="store_true", help="只校验契约 MD5")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    args = parser.parse_args()

    problems: list[str] = []
    if args.contracts:
        problems.extend(check_contracts(SOURCE_CONTRACTS, PROJECT_ROOT / "contracts"))
    else:
        if not args.source.is_dir():
            print(f"[ERROR] 源目录不存在: {args.source}")
            return 2
        problems.extend(check_copy(args.source, PROJECT_ROOT))
        problems.extend(check_contracts(SOURCE_CONTRACTS, PROJECT_ROOT / "contracts"))
        problems.extend(check_disconnect())

    if problems:
        for item in problems[:40]:
            print(f"[ERROR] {item}")
        print(f"[ERROR] 共 {len(problems)} 项不通过")
        return 1
    print("[INFO] verify_migration PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
