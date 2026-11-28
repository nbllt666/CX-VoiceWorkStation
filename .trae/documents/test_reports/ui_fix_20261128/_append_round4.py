"""追加本轮（round_4）证据到 summary.json（只追加，不改历史 round）。"""
import json
from pathlib import Path

path = Path(r"c:\CX-VoiceWorkStation\.trae\documents\test_reports\ui_fix_20261128\summary.json")
data = json.loads(path.read_text(encoding="utf-8"))

round_4 = {
    "id": "round_4",
    "change": "bpm-unify-master-audition-layout",
    "generated_at": "2026-11-28T19:10:00+08:00",
    "method": (
        "用户引用教程「已知限制」要求修复三项：走带 BPM ≠ 草稿 BPM、试听音不是成品、时间线默认较矮。"
        "AskUserQuestion 裁决 BPM「两处彻底统一」、试听音「合成后自动切成品试听」、旧布局「整体重置旧布局」。"
    ),
    "issues_found": [
        {
            "id": "F16",
            "severity": "major",
            "summary": "走带 BPM 只改本地 bpmOverride，不写草稿；谱面标题仍显示草稿 BPM，刷新回弹",
            "root_cause": "契约无修改 score.bpm 的命令，前端只能保留第二套速度",
            "fix": "契约 MINOR 1.3.0 新增 set_bpm（幂等、范围 (0,400]）；走带经命令总线写回草稿，失败回退；删除 pendingBpm/notice",
            "evidence": "bpm-master-1080.png；真实后端 v0→v1、刷新保持 90；compose-editing.spec.ts",
        },
        {
            "id": "F17",
            "severity": "major",
            "summary": "走带永远播放本地 Tone 合成音，合成完成后同一界面听不到成品",
            "root_cause": "playback 音源固定为 buildPlaybackPlan + PolySynth，与任务 audio_url 无关",
            "fix": "auditionStore 记录草稿→歌曲；TransportProvider 在任务 completed 后注入成品源（HTMLAudioElement）；徽标 + 回到本地预览；Mock 禁用",
            "evidence": "master-audition-1080.png；徽标可见、BPM 锁定、拍位 0→0.25、退回预览恢复；masterAudition.test.tsx 4 例",
        },
        {
            "id": "F18",
            "severity": "major",
            "summary": "音频时间线默认过矮（旧配置 240−190 实际仅 50 px）",
            "root_cause": "dockview 在参考面板下方新建分组时会从参考分组切走空间，旧 initialHeight 未计入任务面板",
            "fix": "computePanelPlacements 按停靠高度分配（时间线 110–300、任务 140–190）；LAYOUT_SCHEMA_VERSION 1→2 一次性重置旧布局",
            "evidence": "layout-measure.json（1080：389/300/189；720：268/110/140）；layout-migration-1080.png",
        },
        {
            "id": "F19",
            "severity": "minor",
            "summary": "GN-004 复审发现：工具面写入 400 BPM 后，BPM 输入框聚焦未编辑直接失焦会静默写回 300（version+1）",
            "root_cause": "commitBpm 无条件按 30–300 收敛并提交",
            "fix": "未编辑/等值时只回填不提交；补充 transportBar 单测",
            "evidence": "transportBar.test.tsx『BPM 未编辑直接失焦时原样回填，不提交命令』",
        },
    ],
    "results": {
        "backend_subset": {
            "command": "python -m pytest tests/test_cxfc_plugin.py tests/test_tool_registry.py tests/test_draft_registry.py tests/test_contract_alignment.py tests/test_protocol_contract.py -q",
            "result": "PASS",
            "detail": "168 passed",
        },
        "backend_full": {
            "command": "python -m pytest -q -rs",
            "result": "PARTIAL",
            "detail": "776 passed, 1 skipped, 4 failed；4 项为本机 config.json（%APPDATA% 路径）断言，与本次变更无关；1 skipped 为无 fluidsynth/SoundFont",
        },
        "frontend_typecheck": {"command": "npm run typecheck", "result": "PASS", "detail": "0 错"},
        "frontend_unit": {"command": "npm run test", "result": "PASS", "detail": "39 files / 224 tests"},
        "frontend_e2e": {"command": "npm run e2e", "result": "PASS", "detail": "24 passed（新增 BPM 写回与旧布局迁移两条）"},
        "frontend_build": {"command": "npm run build", "result": "PASS", "detail": "成功"},
        "real_backend_bpm": {
            "command": "node frontend/node_modules/.vws-tutorial/probe-bpm-master.mjs",
            "result": "PASS",
            "detail": "v0→v1；标题与走带均 90；刷新后 90；consoleErrors=[]；探针草稿已删除",
        },
        "real_backend_master": {
            "command": "node frontend/node_modules/.vws-tutorial/probe-master-audition.mjs",
            "result": "PASS",
            "detail": "徽标可见；BPM 90 锁定；播放拍位 0→0.25；退回预览恢复；consoleErrors=[]；探针草稿与歌曲目录已删除",
        },
        "real_backend_layout": {
            "command": "node frontend/node_modules/.vws-tutorial/measure-layout-real.mjs",
            "result": "PASS",
            "detail": "1080：389/300/189；720：268/110/140（全新上下文、真实后端）",
        },
        "real_backend_layout_migration": {
            "command": "node frontend/node_modules/.vws-tutorial/probe-layout-migration.mjs",
            "result": "PASS",
            "detail": "旧 v1 信封 → toast 可见、时间线 300、重建后 schemaVersion=2、二次刷新不重复",
        },
        "verify_migration": {"command": "python tools/verify_migration.py", "result": "PASS", "detail": "契约 1.3.0 在允许清单内"},
        "offline_manifest": {
            "command": "python tools/build_offline_manifest.py --all",
            "result": "PASS",
            "detail": "MANIFEST 18480 / checksums 92 / build-info b2964af1…",
        },
        "verify_offline": {
            "command": "python tools/verify_offline.py --no-smoke",
            "result": "PASS",
            "detail": "PASS=8 WARN=1 FAIL=0（enginepack 既有 WARN；最终构建后重跑）",
        },
    },
    "evidence": {
        "screenshots": [
            ".trae/documents/test_reports/ui_fix_20261128/bpm-master-1080.png",
            ".trae/documents/test_reports/ui_fix_20261128/master-audition-1080.png",
            ".trae/documents/test_reports/ui_fix_20261128/layout-1440x1080.png",
            ".trae/documents/test_reports/ui_fix_20261128/layout-1280x720.png",
            ".trae/documents/test_reports/ui_fix_20261128/layout-migration-1080.png",
        ],
        "layout_measure": ".trae/documents/test_reports/ui_fix_20261128/layout-measure.json",
        "change_doc": ".trae/documents/20261128_模块4_走带BPM统一与成品试听.md",
    },
    "gn004": {
        "agent_id": "95f047cf-bca1-46b0-ab74-ce8e08814a50",
        "verdict": "警示放行（CAUTION-PASS；SB-B 已闭合；0 硬阻断 / 0 软阻断；F1 建议修正）",
        "recheck": {
            "agent_id": "95f047cf-bca1-46b0-ab74-ce8e08814a50",
            "mode": "resume（完整口径复核）",
            "verdict": "进行中",
        },
    },
    "not_executed": [
        "真实 SVC 合成→任务完成→自动切成品（引擎/模型未就绪；用真实任务元数据+WAV 验证前端路径）",
        "1280×720 时间线可见 110 px 为空间约束保底值（谱面保留 268 px）",
    ],
}

data["rounds"].append(round_4)
for item in round_4["not_executed"]:
    data["not_executed"].append(
        {
            "item": item.split("（")[0],
            "detail": item,
            "reason": "本轮明确不记 PASS，见变更文档 5.3",
        }
    )
data["generated_at"] = "2026-11-28T19:10:00+08:00"
path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("summary.json 已追加 round_4")
