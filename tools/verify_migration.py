"""迁移完整性校验：源全量清单比对 + 契约 MD5 + 断链扫描。

用法：
    python tools/verify_migration.py [--contracts] [--source PATH]
退出码 0 = 全部通过；1 = 存在差异；2 = 参数/工具自身错误。

降级口径（不阻断）：
  - 源目录不存在 → `[WARN]` 跳过逐文件比对，仍执行契约校验与断链扫描
  - 源契约目录不存在 → `[WARN]` 跳过契约比对
  （离开开发机后不再 `exit 2`，"后端不可验"由 `tools/verify_offline.py` 的
   `MANIFEST.sha256` 源码覆盖承接）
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

# 迁移阶段有意修改的文件（spec §4 Impact 已列明）；内容允许与源不同。
# 🔴 本表为**显式白名单**：只允许登记「路径 → 理由」，禁止无理由的纯路径豁免；
#    每条理由必须指向具体的 spec / 契约变更单，便于审查时逐条复核。
#    新增条目前请先确认：该差异是否真的经过人类裁决（否则应修代码而不是加白名单）。
MODIFIED_ALLOWLIST: dict[str, str] = {
    # —— 启动/交付脚本 ——
    "start.bat": "Task 13 离线安装：解释器探测链与 wheelhouse/venv 路径改造",
    # —— 契约与规则锚点 ——
    "AGENTS.md": "模块级规则载体，随 spec/契约变更追加变更注记",
    "README.md": "用户向入口锚点，随模块清单与计数变更同步",
    "requirements.txt": "依赖声明补齐 mcp/referencing/python-multipart 等运行时依赖",
    "Dockerfile": "容器化路径：pip 源、单 worker、不 COPY engines（Dockerfile 注释已说明）",
    ".dockerignore": "与 Dockerfile 的 COPY 清单逐条对齐，避免 COPY 被 ignore 的路径",
    # —— 后端：配置与装配 ——
    "workstation/config.py": "配置三段合并（default/config.json/环境变量）+ 新增 svc/voice_library/desktop/updater/enginepack 段",
    "workstation/main.py": "路由与中间件装配：/ui 托管、/mcp、CXFC、svc 安装 API",
    # —— 后端：契约实现 ——
    "workstation/music/score.py": "歌谱 v1→v2 迁移 + melody_name（score-v2 2.1.0）",
    "workstation/music/inventory.py": "music-inventory 契约落位（乐器与鼓键枚举）",
    "workstation/music/draft_registry.py": "T12 草稿命令总线：rename_track/set_bpm、undo/redo、原子落盘",
    "workstation/music/musicxml_import.py": "T5 桌面秒开：music21 改惰性导入，避免冷启动阻塞 HTTP 就绪",
    # —— 后端：服务与流水线 ——
    "workstation/services/song_pipeline.py": "T12 事件流接入 + T5 统一工具注册表 + 曲库读时归一",
    "workstation/services/duet_pipeline.py": "T5 六阶段 duet 流水线（separate→split→analyze→svc→mix）",
    "workstation/services/cxfc_registration.py": "T2 复用 tool_registry 载荷；T5 注册/心跳改后台任务",
    "workstation/services/vocal_analysis.py": "音域分析/自动升降 key（enhance-cover-pitch-analysis-duet）",
    # —— 后端：API 层 ——
    "workstation/api/cxfc_plugin.py": "CXFC 工具面随契约 1.1.0~1.3.0 演进（21/22 命令、工具描述）",
    "workstation/api/audio_files.py": "T10 新增 projects 类别（data/projects 受控目录）",
    "workstation/api/sovits_svc.py": "T5 SVC 多引擎（seedvc/yingmusic）接入与兼容别名",
    "workstation/api/duet.py": "T5 双人合唱端点（/api/duet/*）",
    "workstation/api/music.py": "T12 事件发布接入 + 歌谱 v2 字段透传",
    "workstation/api/svc.py": "SVC 服务态 API（引擎列表/在线安装/推理）",
    "workstation/api/voice_refs.py": "音色引用 CRUD（voice-ref 契约 1.0.0）",
    "workstation/protocols/tool_registry.py": "T2 统一工具注册表（18 工具、svc 3 action、21/22 命令描述）",
    # —— 测试与夹具 ——
    "tests/test_config.py": "配置新增段与路径归一化的断言更新",
    "tests/test_inventory.py": "music-inventory 契约落位后的枚举断言",
    "tests/test_score.py": "歌谱 v2 契约演进（accompaniment_tracks/melody_name）",
    "tests/test_music_api.py": "歌谱 REST 端点随 v2 契约与草稿注册表调整",
    "tests/test_contract_alignment.py": "T2 统一注册表 + 契约 1.1.0/1.2.0/2.1.0 快照对齐",
    "tests/test_song_pipeline.py": "T12 事件流 + T5 注册表接线后的用例更新",
    "tests/test_duet_pipeline.py": "T5 duet 流水线接入统一注册表后的用例更新",
    "tests/test_protocol_contract.py": "协议契约（voicews_protocols.pyi 1.1.0）签名对齐",
    "tests/test_config_contract.py": "配置契约 1.2.0 字段对齐",
    "tests/test_draft_registry.py": "用例隔离 music.songs_dir，避免全量回归污染 data/songs",
    "tests/test_cxfc_plugin.py": "契约 1.1.0 rename_track → 工具描述与快照断言",
    "tests/fixtures/cxfc_core_tools_snapshot.json": "契约 1.1.0/1.3.0 后按当前定义重生成的工具快照",
    # —— 校验工具自身 ——
    "tools/verify_migration.py": "校验工具自身：豁免清单结构升级时需要豁免本文件",
}

# 契约文件允许与源契约不同的清单（s0601 变更；默认空 = 冻结后不应有任何差异）
CONTRACT_MODIFIED_ALLOWLIST = {
    # 1.1.0 MINOR：新增第 21 命令 rename_track（只增不改）
    "command-protocol.schema.json",
    # 2.1.0 MINOR：新增可选 melody_name（只增不改）
    "score-v2.schema.json",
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


def validate_allowlist() -> list[str]:
    """白名单自检：每条必须有非空理由（禁止纯路径豁免）。"""
    problems: list[str] = []
    for rel, reason in MODIFIED_ALLOWLIST.items():
        if not isinstance(reason, str) or not reason.strip():
            problems.append(f"豁免清单条目缺少理由: {rel}")
        if not (PROJECT_ROOT / rel).exists():
            problems.append(f"豁免清单条目在本仓库不存在（疑似失效）: {rel}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--contracts", action="store_true", help="只校验契约 MD5")
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    args = parser.parse_args()

    problems: list[str] = []
    problems.extend(validate_allowlist())

    if args.contracts:
        if not SOURCE_CONTRACTS.is_dir():
            print(f"[WARN] 源契约目录不存在，跳过契约比对（不阻断，非开发机环境）: {SOURCE_CONTRACTS}")
        else:
            problems.extend(check_contracts(SOURCE_CONTRACTS, PROJECT_ROOT / "contracts"))
    else:
        if args.source.is_dir():
            problems.extend(check_copy(args.source, PROJECT_ROOT))
        else:
            print(
                f"[WARN] 源目录不存在，跳过逐文件比对（降级为契约校验 + 断链扫描）: {args.source}"
            )
        if SOURCE_CONTRACTS.is_dir():
            problems.extend(check_contracts(SOURCE_CONTRACTS, PROJECT_ROOT / "contracts"))
        else:
            print(f"[WARN] 源契约目录不存在，跳过契约比对（不阻断）: {SOURCE_CONTRACTS}")
        problems.extend(check_disconnect())

    if problems:
        for item in problems[:40]:
            print(f"[ERROR] {item}")
        print(f"[ERROR] 共 {len(problems)} 项不通过")
        return 1
    print(
        f"[INFO] verify_migration PASS（豁免清单 {len(MODIFIED_ALLOWLIST)} 条，均含理由）"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
