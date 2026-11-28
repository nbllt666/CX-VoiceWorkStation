"""一次性校验脚本（契约 1.1.0 + 工具快照重生成）。"""
import json
import sys
from pathlib import Path

ROOT = Path(r"c:\CX-VoiceWorkStation")
sys.path.insert(0, str(ROOT))

contract_path = ROOT / "contracts" / "command-protocol.schema.json"
protocol = json.loads(contract_path.read_text(encoding="utf-8"))
commands = protocol["properties"]["command"]["enum"]
assert len(commands) == 21, f"期望 21 命令，实际 {len(commands)}"
assert "rename_track" in commands
assert "args_rename_track" in protocol["definitions"], "缺少 args_rename_track"
print(f"OK contract version={protocol['x-version']} commands={len(commands)}")

from workstation.protocols import tool_registry  # noqa: E402

snapshot_path = ROOT / "tests" / "fixtures" / "cxfc_core_tools_snapshot.json"
snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
new_tools = tool_registry.get_tool_definitions("core")
new_skills = tool_registry.get_skill_definitions()
changed = [t["name"] for t, old in zip(new_tools, snapshot["tools"]) if t != old]
print(f"changed tools: {changed}")
assert changed in ([], ["music_edit_score"]), f"预期仅 music_edit_score 变化，实际 {changed}"
assert len(new_tools) == len(snapshot["tools"]), "工具数量不应变化"
assert new_skills == snapshot["skills"], "skills 不应变化"
if not changed:
    print("snapshot up-to-date")
    raise SystemExit(0)
snapshot["tools"] = new_tools
snapshot["skills"] = new_skills
snapshot_path.write_text(
    json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
)
print(f"snapshot updated: {snapshot_path}")
