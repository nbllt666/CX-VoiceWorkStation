# GN-004 交付前审查记录（第二轮）

```yaml
timestamp: "2026-11-07 22:50:00"
agent_id: "43288a31-18d4-4603-aa35-40fa8afef31c"
subagent_type: "GN-004"
change_id: "add-seedvc-yingmusic-engines-and-desktop-distribution"
conclusion: "阻断"
previous_id: "6e85996b-32eb-44ed-b90d-229705610aba"
retry_count: 1
```

## 结论

阻断 2 项、软阻断 1 项、观察 8 项；方向无漂移。问题集中在「闭合证据与交付对象不一致」。

## 阻断项与处置

- **B2 交付安装包早于最终代码**（含旧 `instance_id`、旧 YingMusic、旧试听 500）。
  - 处置：用最终代码重建 `--dir` → rcedit → NSIS/portable；容器重建 AppImage/deb。实体核对打包资源含最终修复；打包态启动 READY + `/health` 200 + `instance_id` 相等；NSIS 安装/卸载 7/7；更新器 31/31；Linux 静态校验 PASS。证据 `final_windows_*`、`final_linux_*`、`final_artifacts.txt`；变更文档 `20261107_模块5_重建交付安装包.md`。
- **B3 Task 1.3 契约 [V] 假闭合 / 五处状态矛盾**。
  - 处置：`tasks.md` Task 1 与 1.3 改为 `[ ]`；`current-note` 与 `spec` S2 标注「契约 [V] 留痕待交付确认」；checklist A 段保持 `[ ]`。留待交付 [V] 一并确认。

## 软阻断与处置

- **SB-B `data/songs` 清理根因不成立（全量 pytest 仍产生 2 个残留）**。
  - 根因：`tests/test_draft_registry.py` 的 `submit_draft` 用例未隔离 `music.songs_dir`，真实 `get_song_pipeline().submit()` 写入默认目录。
  - 处置：autouse fixture 隔离 songs/svc/singing_engine；删除 2 个残留；复跑 `test_draft_registry.py` 73 passed 且 `git status data/songs` 干净；变更文档 `20261107_模块3_修复草稿提交污染歌曲目录.md`。

## 观察项处置

- O-A `generated_at` 时间倒挂 → 改为 23:20（晚于全部 final 证据）并补重建记录。
- O-B tasks 747 → 748。
- O-C Docker/后端冒烟早于最终代码 → 在 risk 中保留；本轮不重建 Docker（镜像不交付）。
- O-D contracts/README 陈旧 → AGENTS §7.4 注明其为历史冻结说明。
- O-E issue_id 重复 → 本轮 4 份新文档已改为唯一 id（模块0-02 / 模块3-04 / 模块5-04 / 模块5-05）；更早的历史重复保留（不影响交付）。
- O-F spec S4 → 改为「未闭合（9.2b 未实现）」。
- O-G manifest 路径边界 → 记录为低风险口径（engine.json 仅本地安装器写入）。
- O-H final 日志无 EXIT 文本 → summary 记录 EXIT；后续日志带退出码。
