"""把模板中的 {{IMG:name}} 替换为 base64 内嵌截图，输出单文件 HTML 教程。"""
import base64
import pathlib
import re

ROOT = pathlib.Path(r"C:\CX-VoiceWorkStation")
SHOTS = ROOT / ".trae" / "documents" / "test_reports" / "tutorial_20261128"
TEMPLATE = SHOTS / "build" / "template.html"
OUT_DIR = ROOT / "docs"
OUT = OUT_DIR / "操作教程-CX-VoiceWorkStation.html"

html = TEMPLATE.read_text(encoding="utf-8")
tokens = sorted(set(re.findall(r"\{\{IMG:([a-z0-9\-]+)\}\}", html)))
missing = [t for t in tokens if not (SHOTS / f"{t}.png").exists()]
if missing:
    raise SystemExit(f"缺少截图: {missing}")

total = 0
for name in tokens:
    data = (SHOTS / f"{name}.png").read_bytes()
    total += len(data)
    uri = "data:image/png;base64," + base64.b64encode(data).decode("ascii")
    html = html.replace(f"{{{{IMG:{name}}}}}", uri)

leftover = re.findall(r"\{\{IMG:[^}]+\}\}", html)
if leftover:
    raise SystemExit(f"仍有未替换占位符: {leftover}")

OUT_DIR.mkdir(parents=True, exist_ok=True)
OUT.write_text(html, encoding="utf-8")
print(f"images={len(tokens)} raw={total/1024/1024:.2f}MB out={OUT.stat().st_size/1024/1024:.2f}MB -> {OUT}")
