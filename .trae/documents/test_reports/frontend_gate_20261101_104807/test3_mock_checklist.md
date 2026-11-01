# Test3 Mock 回归检查清单（T8/T9 前端）

> 执行时间：2026-11-01 10:48
> 执行方式：`VITE_MOCK=1`（`src/tests/setup.ts` 全局 stub），单测即 Mock 回归。

## 覆盖端点

- [x] `POST /api/audio-uploads`：上传成功返回 `audio_path`，非法扩展/超限不落盘
- [x] `GET /api/audio-files/{category}`：songs / svc-results / duet / projects 列表
- [x] `GET /api/audio-files/{category}/{name}/peaks`：波形峰值（缺失时回退 WaveSurfer）
- [x] `POST /api/cover/analyze`：`separation_used` / `recommended_transpose` / `range_warning`
- [x] `GET /api/cover/model-profiles`：模型画像列表
- [x] `GET /api/cover/duet`：分离能力（未就绪）
- [x] `POST /api/cover/duet`：分离未就绪 → 503 指引
- [x] `GET /api/sovits-svc/models`：只读模型列表
- [x] `POST /api/sovits-svc/infer`：推理结果 URL
- [x] `GET /tools` / `GET /skills` / `POST /call`：CXFC 清单与手动调用
- [x] `GET /api/protocols/status`：CXFC 注册状态 + MCP 信息
- [x] `POST /mcp`：initialize / tools/list JSON-RPC 响应
- [x] `GET /api/settings/status`：server/features/external_paths/offline
- [x] `DELETE /api/music/songs/{id}`：仅歌曲类别删除

## 交互断言

- [x] 翻唱：上传 → 分析（推荐转调/警告/分离标记）→ SVC 推理下载
- [x] 合唱：未就绪禁用提交；就绪后提交 → 轮询展示阶段/实际 transpose/成品
- [x] 音频库：分类切换、波形/试听、仅 songs 删除
- [x] 协议：手动调用记录、MCP 联调记录、localStorage 持久化
- [x] 设置：运行信息只读展示，外部路径缺失提示

## 结论

- Mock 回归：**PASS**（`src/tests` 7 个 T8/T9 测试文件 17 条用例全部通过）。
- 备注：本清单对应 s0402 的 `test3_mock_checklist.md`；`VITE_MOCK=1` 为测试环境默认值。
