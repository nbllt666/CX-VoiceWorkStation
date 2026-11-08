"""离线包校验（Task 13）。

硬校验（任一失败则退出码 1）：
  1. 离线物料结构完整（wheelhouse / npm-cache / dist / build-info / 两份 sha256 清单）
  2. `MANIFEST.sha256` 逐条存在性与 sha256 一致
  3. `checksums.sha256` 逐条存在性与 sha256 一致
  4. `frontend/dist` 与 `frontend/build-info.json` 逐文件哈希一致且无多余/缺失文件
  5. wheelhouse 能覆盖 `requirements.txt` 全部要求
  6. npm 缓存清单有效（package-lock 哈希一致、tarball 均在缓存索引中）
  7. 前端产物无未登记外链（html 禁止外链；js/css 的 CDN 域名须在
     `vendor/offline-exceptions.json` 登记，登记项降级为 WARN）

非阻断项：
  - `vendor/python-3.13` 可移植运行时缺失 → WARN（需外部 3.13，不阻断）
  - `/ui`、`/mcp` 冒烟：后端未启动 → SKIP；`/ui` 未托管 → WARN（T15 待实现）

用法：
    .venv\\Scripts\\python.exe tools\\verify_offline.py [--no-smoke] [--base-url URL] [-v]
退出码 0 = 硬校验全过。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime
from fnmatch import fnmatch
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from build_offline_manifest import (  # noqa: E402
    BUILD_INFO_NAME,
    CHECKSUMS_NAME,
    MANIFEST_NAME,
    NPM_CACHE_MANIFEST_NAME,
    PROJECT_ROOT,
    sha256_file,
)

EXCEPTIONS_NAME = "vendor/offline-exceptions.json"

# 运行时按 CDN 拉取资源的常见域名（命中即需登记豁免）
CDN_DOMAINS = {
    "cdn.jsdelivr.net",
    "unpkg.com",
    "cdnjs.cloudflare.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "ajax.googleapis.com",
    "esm.sh",
    "cdn.skypack.dev",
    "registry.npmjs.org",
    "jspm.io",
}

URL_RE = re.compile(r"https?://[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+")
HTML_EXTERNAL_RE = re.compile(r"(?:href|src)\s*=\s*[\"']?(?:https?:)?//")
REQ_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]+")

RESULTS: list[tuple[str, str, str]] = []  # (level, title, detail)


def log(level: str, title: str, detail: str = "") -> None:
    """记录并打印一条校验结果。level ∈ {PASS, WARN, FAIL, SKIP, INFO}。"""
    RESULTS.append((level, title, detail))
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{stamp}] [{level}] {title}"
    if detail:
        line += f" — {detail}"
    print(line)


def canonical(name: str) -> str:
    """PEP 503 归一化分发名。"""
    return re.sub(r"[-_.]+", "-", name).lower()


def wheel_dist_name(path: Path) -> str:
    """从 wheel 文件名解析分发名（首个以数字开头的段之前即名称）。"""
    segments = path.name.split("-")
    name_parts: list[str] = []
    for segment in segments:
        if segment and segment[0].isdigit():
            break
        name_parts.append(segment)
    return canonical("-".join(name_parts))


def parse_requirements(path: Path) -> list[str]:
    """解析 requirements.txt 的分发名（忽略注释、选项与行内标记）。"""
    names: list[str] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or line.startswith("-"):
            continue
        line = line.split(";", 1)[0].split("[", 1)[0].strip()
        match = REQ_NAME_RE.match(line)
        if match:
            names.append(canonical(match.group(0)))
    return names


def verify_manifest(rel_name: str) -> None:
    """校验一份 `<sha256>  <path>` 清单：路径存在且哈希一致。"""
    target = PROJECT_ROOT / rel_name
    if not target.is_file():
        log("FAIL", f"{rel_name} 存在性", "文件缺失，请先运行 tools/build_offline_manifest.py")
        return
    missing: list[str] = []
    mismatched: list[str] = []
    total = 0
    for raw in target.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            mismatched.append(f"格式异常: {line[:80]}")
            continue
        digest, rel = parts[0], parts[1].strip()
        total += 1
        path = PROJECT_ROOT / rel
        if not path.is_file():
            missing.append(rel)
        elif sha256_file(path) != digest:
            mismatched.append(rel)
    if missing or mismatched:
        detail = f"{len(missing)} 缺失 / {len(mismatched)} 哈希不一致（共 {total} 条）"
        sample = (missing + mismatched)[:5]
        log("FAIL", f"{rel_name} 校验", f"{detail}；示例: {', '.join(sample)}")
    else:
        log("PASS", f"{rel_name} 校验", f"{total} 条全部一致")


def verify_dist_vs_build_info() -> dict | None:
    """校验 dist 与 build-info 的逐文件哈希一致，返回 build-info 内容。"""
    info_path = PROJECT_ROOT / BUILD_INFO_NAME
    dist_root = PROJECT_ROOT / "frontend" / "dist"
    if not info_path.is_file():
        log("FAIL", "build-info 存在性", f"{BUILD_INFO_NAME} 缺失")
        return None
    if not dist_root.is_dir():
        log("FAIL", "dist 存在性", "frontend/dist 缺失")
        return None
    try:
        info = json.loads(info_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        log("FAIL", "build-info 解析", f"JSON 非法: {exc}")
        return None

    declared: dict[str, str] = info.get("dist_files") or {}
    if not declared:
        log("FAIL", "build-info 内容", "缺少 dist_files 哈希清单")
        return info

    actual: dict[str, str] = {}
    for current, dirs, names in os.walk(dist_root):
        dirs[:] = [d for d in dirs if d not in {"__pycache__"}]
        for name in names:
            path = Path(current) / name
            actual[path.relative_to(dist_root).as_posix()] = sha256_file(path)

    missing = sorted(set(declared) - set(actual))
    extra = sorted(set(actual) - set(declared))
    changed = sorted(rel for rel in set(declared) & set(actual) if declared[rel] != actual[rel])

    required_keys = {"generated_at", "toolchain", "inputs", "dist_fingerprint"}
    missing_keys = sorted(required_keys - set(info))
    if missing_keys:
        log("WARN", "build-info 字段", f"缺少字段: {', '.join(missing_keys)}")

    if missing or extra or changed:
        detail = (
            f"缺失 {len(missing)} / 多余 {len(extra)} / 哈希不一致 {len(changed)}"
            f"；示例: {(missing + extra + changed)[:5]}"
        )
        log("FAIL", "dist ↔ build-info", detail)
    else:
        log(
            "PASS",
            "dist ↔ build-info",
            f"{len(actual)} 个文件全部一致（指纹 {info.get('dist_fingerprint', '')[:16]}…）",
        )
    return info


def verify_requirements_coverage() -> None:
    """校验 wheelhouse 覆盖 requirements.txt 的全部要求。"""
    req_path = PROJECT_ROOT / "requirements.txt"
    wheel_dir = PROJECT_ROOT / "vendor" / "wheelhouse"
    if not req_path.is_file():
        log("FAIL", "requirements.txt", "文件缺失")
        return
    if not wheel_dir.is_dir():
        log("FAIL", "wheelhouse", "vendor/wheelhouse 缺失")
        return
    wheels = sorted(wheel_dir.glob("*.whl"))
    if not wheels:
        log("FAIL", "wheelhouse", "vendor/wheelhouse 内无 wheel 文件")
        return
    available = {wheel_dist_name(p) for p in wheels}
    required = parse_requirements(req_path)
    uncovered = [name for name in required if name not in available]
    if uncovered:
        log(
            "FAIL",
            "wheelhouse 覆盖 requirements",
            f"{len(uncovered)}/{len(required)} 未覆盖: {', '.join(uncovered)}",
        )
    else:
        log(
            "PASS",
            "wheelhouse 覆盖 requirements",
            f"{len(required)} 项要求全部有 wheel（wheel 总数 {len(wheels)}）",
        )


TARBALL_RE = re.compile(r"request-cache:(https://[^\s\"\\]+\.tgz)")


def verify_npm_cache() -> None:
    """校验 npm 缓存清单与缓存实体一致。"""
    manifest_path = PROJECT_ROOT / NPM_CACHE_MANIFEST_NAME
    cache_root = PROJECT_ROOT / "vendor" / "npm-cache"
    index_root = cache_root / "_cacache" / "index-v5"
    lock_path = PROJECT_ROOT / "frontend" / "package-lock.json"

    if not manifest_path.is_file():
        log("FAIL", "npm 缓存清单", f"{NPM_CACHE_MANIFEST_NAME} 缺失")
        return
    if not index_root.is_dir():
        log("FAIL", "npm 缓存实体", "vendor/npm-cache/_cacache/index-v5 缺失")
        return
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        log("FAIL", "npm 缓存清单", f"JSON 非法: {exc}")
        return

    problems: list[str] = []
    lock_sha = (data.get("package_lock") or {}).get("sha256")
    if lock_path.is_file() and lock_sha != sha256_file(lock_path):
        problems.append("package-lock.json 哈希与缓存清单不符（锁文件已变，需重新填充缓存）")

    cached: set[str] = set()
    for current, _dirs, names in os.walk(index_root):
        for name in names:
            try:
                text = (Path(current) / name).read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            cached.update(TARBALL_RE.findall(text))

    declared = data.get("tarballs") or []
    absent = [url for url in declared if url not in cached]
    if absent:
        problems.append(f"{len(absent)} 个登记 tarball 不在缓存索引中，示例: {absent[:2]}")
    if not declared:
        problems.append("缓存清单未登记任何 tarball")
    if data.get("tarball_count") != len(declared):
        problems.append("tarball_count 与 tarballs 长度不一致")

    if problems:
        log("FAIL", "npm 缓存", "；".join(problems))
    else:
        log(
            "PASS",
            "npm 缓存",
            f"{len(declared)} 个 tarball 全部在缓存索引内（缓存文件 {data.get('cache_file_count')}）",
        )


def load_exceptions() -> list[dict]:
    """读取外链豁免登记表。"""
    path = PROJECT_ROOT / EXCEPTIONS_NAME
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return []
    return data.get("exceptions") or []


def verify_external_links() -> None:
    """扫描 dist：html 禁止外链；js/css 的 CDN 域名须有登记豁免。"""
    dist_root = PROJECT_ROOT / "frontend" / "dist"
    index_html = dist_root / "index.html"
    failures: list[str] = []
    registered: list[str] = []
    neutral: list[str] = []

    if not index_html.is_file():
        log("FAIL", "外链扫描", "frontend/dist/index.html 缺失")
        return
    html_text = index_html.read_text(encoding="utf-8", errors="ignore")
    if HTML_EXTERNAL_RE.search(html_text):
        failures.append("index.html 含外部 href/src 引用")

    exceptions = load_exceptions()
    assets = sorted(
        path
        for path in dist_root.rglob("*")
        if path.is_file() and path.suffix in {".js", ".css", ".mjs"}
    )
    for path in assets:
        rel = (Path("frontend") / "dist" / path.relative_to(dist_root)).as_posix()
        text = path.read_text(encoding="utf-8", errors="ignore")
        for match in URL_RE.finditer(text):
            url = match.group(0).rstrip(").,;\"'")
            domain = re.sub(r"^https?://", "", url).split("/")[0].split(":")[0].lower()
            if domain not in CDN_DOMAINS:
                neutral.append(f"{domain} ({rel})")
                continue
            context = text[max(0, match.start() - 260) : match.start() + 260]
            hit = next(
                (
                    exc
                    for exc in exceptions
                    if exc.get("domain", "").lower() == domain
                    and fnmatch(rel, exc.get("file_glob", "*"))
                    and re.search(exc.get("context_regex", ""), context)
                ),
                None,
            )
            if hit:
                registered.append(f"{url}（登记: {hit.get('owner_task', '?')}）")
            else:
                failures.append(f"{url}（{rel}）未登记豁免")

    if failures:
        log("FAIL", "dist 外链扫描", f"{len(failures)} 处；示例: {failures[:3]}")
    else:
        log("PASS", "dist 外链扫描", "html 无外链，js/css 无未登记 CDN 域名")
    if registered:
        log(
            "WARN",
            "dist 已登记的外部域名常量",
            f"{len(registered)} 处（非当前运行路径，见 {EXCEPTIONS_NAME}）: "
            + "；".join(registered[:3]),
        )
    if neutral:
        unique_domains = sorted({item.split(" ")[0] for item in neutral})
        log(
            "INFO",
            "dist 非 CDN 外部域名",
            f"{len(neutral)} 处（许可证/规范常量，不触发资源加载）: "
            + ", ".join(unique_domains[:8]),
        )


def verify_python_runtime() -> None:
    """检查可移植 Python 运行时（缺失仅 WARN，不阻断）。"""
    exe = PROJECT_ROOT / "vendor" / "python-3.13" / "python.exe"
    readme = PROJECT_ROOT / "vendor" / "python-3.13" / "README.md"
    if exe.is_file():
        log("PASS", "可移植 Python 运行时", "vendor/python-3.13/python.exe 存在")
    else:
        detail = "vendor/python-3.13 无可执行解释器，需外部 CPython 3.13（详见 README）"
        if not readme.is_file():
            detail += "；且 README 缺失"
        log("WARN", "可移植 Python 运行时", detail)


def verify_enginepacks() -> None:
    """enginepack 段：INDEX 存在则硬校验（文件存在/哈希/大小），不存在仅 WARN。"""
    index_path = PROJECT_ROOT / "dist" / "enginepacks" / "INDEX.json"
    if not index_path.is_file():
        log("WARN", "enginepack 离线包", "dist/enginepacks/INDEX.json 未交付（离线引擎包未构建）")
        return
    try:
        data = json.loads(index_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        log("FAIL", "enginepack INDEX", f"JSON 非法: {exc}")
        return
    packs = data.get("packs") or []
    if not isinstance(packs, list) or not packs:
        log("WARN", "enginepack 离线包", "INDEX.json 未登记任何包")
        return

    base = index_path.parent
    problems: list[str] = []
    for entry in packs:
        if not isinstance(entry, dict):
            problems.append("索引条目不是对象")
            continue
        name = entry.get("pack_path")
        if not name:
            problems.append(f"{entry.get('id', '<无 id>')} 缺少 pack_path")
            continue
        path = base / name
        if not path.is_file():
            problems.append(f"{name} 缺失")
            continue
        if entry.get("sha256") != sha256_file(path):
            problems.append(f"{name} sha256 不符")
        if entry.get("size") not in (None, path.stat().st_size):
            problems.append(f"{name} 大小不符")

    if problems:
        log(
            "FAIL",
            "enginepack INDEX 校验",
            f"{len(problems)}/{len(packs)} 项不符: " + "；".join(problems[:5]),
        )
    else:
        log("PASS", "enginepack INDEX 校验", f"{len(packs)} 个包文件与登记哈希一致")


def http_get(url: str, timeout: float = 3.0) -> tuple[int, str, str]:
    """GET 请求，返回 (状态码, Content-Type, 正文)。"""
    request = urllib.request.Request(url, headers={"Accept": "*/*"})
    with urllib.request.urlopen(request, timeout=timeout) as resp:
        return resp.status, resp.headers.get("Content-Type", ""), resp.read().decode("utf-8", "ignore")


def http_post_json(url: str, payload: dict, timeout: float = 5.0) -> tuple[int, str, str]:
    """POST JSON（MCP initialize 冒烟），返回 (状态码, Content-Type, 正文)。"""
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as resp:
        return resp.status, resp.headers.get("Content-Type", ""), resp.read().decode("utf-8", "ignore")


def verify_smoke(base_url: str) -> None:
    """后端冒烟：/health 连通性、/ui 托管、/mcp initialize。后端未启动则 SKIP。"""
    try:
        status, _ctype, _body = http_get(f"{base_url}/health")
    except (urllib.error.URLError, OSError, ValueError) as exc:
        log("SKIP", "后端冒烟", f"后端未启动（{base_url} 不可达: {exc}），/ui 与 /mcp 冒烟跳过")
        return
    if status == 200:
        log("PASS", "后端冒烟 /health", "200")
    else:
        log("WARN", "后端冒烟 /health", f"HTTP {status}")

    try:
        status, ctype, body = http_get(f"{base_url}/ui/")
        if status == 200 and "<div id=\"root\"" in body:
            log("PASS", "后端冒烟 /ui", f"200 {ctype.split(';')[0]}，含 root 容器")
        elif status == 404:
            log("WARN", "后端冒烟 /ui", "404 —— /ui 托管未实现（T15 待落地）")
        else:
            log("WARN", "后端冒烟 /ui", f"HTTP {status}，未检出预期 HTML")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            log("WARN", "后端冒烟 /ui", "404 —— /ui 托管未实现（T15 待落地）")
        else:
            log("WARN", "后端冒烟 /ui", f"HTTP {exc.code}")
    except (urllib.error.URLError, OSError) as exc:
        log("WARN", "后端冒烟 /ui", f"请求失败: {exc}")

    try:
        status, ctype, body = http_post_json(
            f"{base_url}/mcp",
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "verify_offline", "version": "1.0"},
                },
            },
        )
        if status in (200, 202) and (("json" in ctype) or ("event-stream" in ctype)):
            log("PASS", "后端冒烟 /mcp", f"{status} {ctype.split(';')[0]}")
        else:
            log("WARN", "后端冒烟 /mcp", f"HTTP {status}，Content-Type={ctype or '空'}")
    except urllib.error.HTTPError as exc:
        log("WARN", "后端冒烟 /mcp", f"HTTP {exc.code}")
    except (urllib.error.URLError, OSError) as exc:
        log("WARN", "后端冒烟 /mcp", f"请求失败: {exc}")


def verify_structure() -> bool:
    """校验离线物料的关键路径与目录是否齐全。"""
    checks = [
        ("vendor/wheelhouse", "dir"),
        ("vendor/wheelhouse-manifest.txt", "file"),
        ("vendor/npm-cache/_cacache", "dir"),
        (NPM_CACHE_MANIFEST_NAME, "file"),
        ("frontend/dist/index.html", "file"),
        (BUILD_INFO_NAME, "file"),
        (MANIFEST_NAME, "file"),
        (CHECKSUMS_NAME, "file"),
    ]
    missing: list[str] = []
    for rel, kind in checks:
        path = PROJECT_ROOT / rel
        if kind == "dir" and not path.is_dir():
            missing.append(rel)
        elif kind == "file" and not path.is_file():
            missing.append(rel)
    if missing:
        log("FAIL", "离线物料结构", f"缺失: {', '.join(missing)}")
        return False
    log("PASS", "离线物料结构", f"{len(checks)} 项关键路径齐全")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="校验离线包完整性与前端产物可离线运行性")
    parser.add_argument("--base-url", default="http://127.0.0.1:8200", help="后端基础地址（默认 8200）")
    parser.add_argument("--no-smoke", action="store_true", help="跳过 /ui 与 /mcp 冒烟")
    parser.add_argument("-v", "--verbose", action="store_true", help="输出额外统计")
    args = parser.parse_args()

    started = datetime.now()
    log("INFO", "verify_offline 开始", f"root={PROJECT_ROOT}")

    if verify_structure():
        verify_manifest(MANIFEST_NAME)
        verify_manifest(CHECKSUMS_NAME)
        info = verify_dist_vs_build_info()
        verify_requirements_coverage()
        verify_npm_cache()
        verify_external_links()
        verify_python_runtime()
        verify_enginepacks()
        if args.verbose and info:
            log(
                "INFO",
                "构建元数据",
                f"生成于 {info.get('generated_at')}；node={info.get('toolchain', {}).get('node')} "
                f"npm={info.get('toolchain', {}).get('npm')} "
                f"commit={info.get('git', {}).get('commit_short')}",
            )
        if args.no_smoke:
            log("SKIP", "后端冒烟", "已按 --no-smoke 跳过")
        else:
            verify_smoke(args.base_url)

    counts = {level: sum(1 for item in RESULTS if item[0] == level) for level in ("PASS", "WARN", "FAIL", "SKIP", "INFO")}
    elapsed = (datetime.now() - started).total_seconds()
    stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(
        f"[{stamp}] [INFO] 汇总: PASS={counts['PASS']} WARN={counts['WARN']} "
        f"FAIL={counts['FAIL']} SKIP={counts['SKIP']} 耗时 {elapsed:.2f}s"
    )
    if counts["FAIL"]:
        print(f"[{stamp}] [ERROR] verify_offline FAIL（{counts['FAIL']} 项硬校验未通过）")
        return 1
    warn_titles = [title for level, title, _ in RESULTS if level == "WARN"]
    if warn_titles:
        print(f"[{stamp}] [WARN] verify_offline PASS（带 WARN）: {', '.join(warn_titles)}")
    else:
        print(f"[{stamp}] [INFO] verify_offline PASS（无 WARN）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
